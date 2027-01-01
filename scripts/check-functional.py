"""Join named execution results to product contracts. Run from repository root."""
import argparse
import datetime
import json
import os
from pathlib import Path
import re
import subprocess

import check_evidence

INVENTORY = "docs/PRODUCT_CAPABILITIES.json"
REGISTER = "docs/FUNCTIONAL_GAPS.json"
DESKTOP = "e2e/desktop.mjs"
SMOKE = "e2e/smoke.mjs"
UNCOLLECTED = "separate suite, result uncollected"
DIMENSIONS = "controls integration persistence accessibility recovery contract".split()
FLAGS = re.compile(r"\b(?:unimplemented!|todo!)\(|throw new Error\(['\"](?:not implemented|placeholder)|on(?:Click|Press|Submit)=\{\(\) => \{\}\}|catch\s*(?:\([^)]*\))?\s*\{\s*\}", re.I)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def read(path):
    file = Path(path)
    require(file.resolve().is_relative_to(Path.cwd()) and file.is_file()
            and not file.is_symlink(), f"Invalid reference {path}")
    data = file.read_text(encoding="utf8")
    require(data.strip(), f"Empty reference {path}")
    return data


def unique(rows, key):
    require(isinstance(rows, list) and rows, "Expected nonempty list")
    values = [row[key].strip().casefold() for row in rows]
    require(all(values) and len(values) == len(set(values)), f"Empty or duplicate {key}")


def validate(caps, gaps):
    unique(caps, "id")
    unique(caps, "name")
    unique(gaps, "id")
    ids = {c["id"] for c in caps}
    for cap in caps:
        key = cap["id"]
        require(re.fullmatch(r"[A-Z]+-[A-Z]+-[0-9]{3}", key), key)
        require(cap["criticality"] in ("P0", "P1"), key)
        require(cap["status"] in ("implemented, runtime unverified", "partially implemented",
                                  "configuration-dependent", "verification blocked"), key)
        for field in ("user", "area", "limitations", "preconditions", "accessibility", "recovery"):
            require(cap[field].strip(), f"{key} missing {field}")
        for field in ("implementation", "platforms", "dimensions"):
            items = cap[field]
            require(isinstance(items, list) and items and all(i.strip() for i in items)
                    and len(items) == len(set(items)), f"{key} invalid {field}")
        require(set(cap["platforms"]) <= {"Web","Android","iOS","Linux","macOS","Windows"}, key)
        require(set(cap["dimensions"]) <= set(DIMENSIONS), key)
        read(cap["requirement_source"])
        for path in cap["implementation"]:
            read(path)
        unique(cap["verification"], "case")
        for test in cap["verification"]:
            path, name = test["path"], test["case"]
            expected = ("node" if path.endswith(".test.js") else "cargo" if path.endswith(".rs")
                        else "desktop" if path == DESKTOP else "separate")
            require(test["runner"] == expected, path)
            source = read(path)
            if expected == "node":
                found = re.search(r'(?m)^\s*test\(["\']' + re.escape(name) + r'["\'],', source)
            elif expected == "cargo":
                found = f"fn {name}(" in source and "#[test]" in source
            else:
                found = name in source
            require(found, f"{key} disconnected test {path} {name}")
    check_evidence.validate_criteria(caps, gaps)
    for gap in gaps:
        require(gap["capability"] in ids and gap["status"] in ("open","resolved","returned"), gap["id"])
        require(gap["classification"] in ("verification blocker", "confirmed defect"), gap["id"])
        if gap["classification"] == "confirmed defect":
            require(gap["severity"] in ("P0", "P1"), gap["id"])
        if gap["status"] == "resolved":
            require(gap["resolution"], gap["id"])
        elif gap["classification"] == "verification blocker":
            # What is missing, why nothing else will do, and what the owner can do about it at what cost.
            for field in ("unavailable", "tried", "owner_action", "cost"):
                require(gap.get(field), f"{gap['id']} needs {field}")


def desktop_results(log):
    """Results of the journeys on the built desktop app, from the file e2e/desktop.mjs writes."""
    return [(DESKTOP, item["name"], "passed" if item["ok"] is True else "failed")
            for item in (json.loads(log) if log else [])]


def ui_results(log):
    if not log:
        return []
    data = json.loads(log)
    results = []
    for suite in data.get("testResults", []):
        for test in suite["assertionResults"]:
            results.append((suite["name"], test["title"], test["status"]))

    def visit(suite):
        for spec in suite.get("specs", []):
            runs = [t["status"] == "expected" and t["expectedStatus"] == "passed"
                    and len(t["results"]) == 1 and t["results"][0]["status"] == "passed"
                    for t in spec["tests"]]
            results.append((spec["file"], spec["title"],
                "passed" if runs and all(runs) else "unverified"))
        for child in suite.get("suites", []):
            visit(child)
    visit(data)
    return results


def combine(files):
    """One table for a commit from the reports of all its suites. Each suite's own job decides whether it passed."""
    reports = [json.loads(Path(file).read_text()) for file in files]
    require(reports, "Expected at least one report")
    first = reports[0]
    for name in ("sha", "repository"):
        require(len({r[name] for r in reports}) == 1, f"Reports differ in {name}")
    require(len({r["suite"] for r in reports}) == len(reports), "Expected one report for each suite")
    listed = [{key: [(t["path"], t["case"], t["runner"]) for t in row["tests"]] for key, row in r["journeys"].items()} for r in reports]
    require(all(one == listed[0] for one in listed), "Reports list different checks")
    waiting = [g for g in first["gaps"] if g["status"] != "resolved"]
    totals = dict.fromkeys(("passed", "failed", "not run"), 0)
    journeys, rows = {}, []
    for key, row in first["journeys"].items():
        tests = []
        for test in row["tests"]:
            found = [t["result"] for r in reports if r["executed"] for t in r["journeys"][key]["tests"]
                     if (t["path"], t["case"]) == (test["path"], test["case"])
                     and t["result"] != UNCOLLECTED and t["path"] not in r["unstarted"]]
            require(len(set(found)) <= 1, f"Reports disagree about {test['case']}")
            tests.append(dict(test, result=found[0] if found else "not run"))
        counts = {name: sum(t["result"] == name for t in tests) for name in ("passed", "not run")}
        counts["failed"] = len(tests) - sum(counts.values())
        for name, count in counts.items():
            totals[name] += count
        open_gaps = [g["id"] for g in waiting if g["capability"] == key]
        passed = [t["case"] for t in tests if t["result"] == "passed"]
        journeys[key] = dict(row, tests=tests, passed=passed, counts=counts, open_gaps=open_gaps)
        rows.append(f"| {key} {row['name']} | {counts['passed']} | {counts['failed']} | {counts['not run']} "
                    f"| {', '.join(open_gaps) or 'none'} |")
    severe = {level: sum(g["severity"] == level for g in waiting) for level in ("P0", "P1")}
    complete = sum(row["counts"]["passed"] == len(row["tests"]) for row in journeys.values())
    summary = "\n".join([
        f"## {first['repository']}: every suite together", f"{first['sha']} · {first['date']}",
        f"{complete} of {len(journeys)} capabilities passed all their mapped checks. Checks: {totals['passed']} passed, "
        f"{totals['failed']} failed, {totals['not run']} not run.",
        f"Known defects: {severe['P0']} P0, {severe['P1']} P1. Not yet confirmed: "
        f"{sum(g['classification'] == 'verification blocker' for g in waiting)}.",
        f"Suites: {', '.join(sorted(r['suite'] for r in reports if r['executed'])) or 'none'}. A pass here is not proof on a real device or live service.",
        "", "| Capability | Passed | Failed | Not run | Open gaps |", "|---|---|---|---|---|", *rows]) + "\n"
    report = dict(repository=first["repository"], suite="combined", sha=first["sha"], date=first["date"],
                  suites=sorted(r["suite"] for r in reports if r["executed"]), comparison=first["comparison"], totals=totals, complete=complete, defects=severe,
                  journeys=journeys, gaps=first["gaps"])
    return report, summary


def outcome(test, log, suite, ui):
    case = re.escape(test["case"])
    if (suite, test["runner"]) in (("ui", "separate"), ("desktop", "desktop")):
        hits = [status for file, title, status in ui
                if file in (test["path"], test["path"].removeprefix("browser/")) or file.endswith("/" + test["path"])
                if title == test["case"]]
        return hits[0] if len(hits) == 1 else "missing or ambiguous"
    if test["runner"] != suite:
        return UNCOLLECTED
    if test["runner"] == "node":
        rows = re.findall(r"^([✔✖﹣]) " + case + r" \([\d.]+m?s\)([^\n]*)$", log, re.M)
        hits = [mark if not suffix.strip() else "incomplete" for mark, suffix in rows]
    else:
        hits = re.findall(r"^test (?:[\w:]+::)?"+case+r" \.\.\. (ok|FAILED|ignored.*)$", log, re.M)
    if len(hits) != 1:
        return "missing or ambiguous"
    return "passed" if hits[0] in ("✔","ok") else "failed"


def publish(summary):
    print(summary)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
            stream.write(summary)


def inspect_sources(paths):
    findings = []
    for path in sorted(paths):
        for index, line in enumerate(read(path).splitlines(), 1):
            if FLAGS.search(line) and not line.strip().startswith("//"):
                findings.append({"path":path, "line":index, "review":"possible stub or silent handler"})
    return findings


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--log", type=Path)
    cli.add_argument("--suite", choices=["node", "cargo", "ui", "desktop"], default="node")
    cli.add_argument("--smoke", type=Path)
    cli.add_argument("--website", type=Path)
    cli.add_argument("--companion", type=Path, action="append", default=[],
                     help="Report of another suite for the same checkout. Repeat for each suite")
    cli.add_argument("--manual", type=Path, help="Independent manual observations for this checkout")
    cli.add_argument("--previous", type=Path)
    cli.add_argument("--combine", type=Path, nargs="+", help="Reports of this commit's suites, to show in one table")
    args = cli.parse_args()
    if args.combine:
        report, summary = combine(args.combine)
        Path("functional-report.json").write_text(json.dumps(report, indent=2)+"\n")
        publish(summary)
        return
    caps = json.loads(read(INVENTORY))
    gaps = json.loads(read(REGISTER))
    validate(caps, gaps)
    sha = git("rev-parse","HEAD")
    repo = "Spectra"
    require(all(cap["id"].startswith(repo.upper() + "-") for cap in caps), "Wrong product")
    log = args.log.read_text() if args.log and args.log.exists() else ""
    log = re.sub(r"\x1b\[[0-9;]*m","",log)
    ui = ui_results(log) if args.suite == "ui" else desktop_results(log) if args.suite == "desktop" else []
    # Browser runs create their evidence directories before running and write the results last.
    unstarted = []
    for source, evidence in ((SMOKE, args.smoke), (check_evidence.WEBSITE_JOURNEY, args.website)):
        if evidence and not evidence.parent.exists():
            unstarted.append(source)
        if evidence and evidence.exists():
            for item in json.loads(evidence.read_text()):
                ui.append((source, item["name"], "passed" if item["ok"] is True else "failed"))
    base = os.getenv("COMPARISON_SHA") or git("rev-parse","HEAD^")
    require(re.fullmatch("[0-9a-f]{40}", base), "Invalid comparison SHA")
    changes = set(git("diff","--name-only","--no-renames",base,sha).splitlines())
    previous = {}
    if args.previous:
        prior = json.loads(args.previous.read_text())
        require(prior["suite"] == args.suite and prior["repository"] == repo and prior["regression"] == "passed"
                and prior["sha"] == base, "Expected successful report for comparison commit")
        previous = prior["journeys"]
    companions = {}
    for path in args.companion:
        other = json.loads(path.read_text())
        runner = {"ui": "separate", "desktop": "desktop"}.get(other["suite"])
        require(runner and other["suite"] != args.suite and runner not in companions and other["sha"] == sha
                and other["repository"] == repo and other["regression"] == "passed",
                "Expected one successful UI or desktop report for this commit")
        companions[runner] = other["journeys"]
    errors, journeys, sources = [], {}, set()
    for path in changes:
        if (path.endswith((".js", ".tsx", ".ts", ".rs")) and Path(path).is_file()
                and not re.search(r"(^|/)(tests?|code_checks|fixtures|mocks|e2e|scripts|dev|browser)/|\.(test|spec)\.", path)
                and Path(path).stat().st_size in range(1, 500000)):
            sources.add(path)
    for cap in caps:
        key = cap["id"]
        sources.update(cap["implementation"])
        tests = [dict(t, result=outcome(t, log, args.suite, ui)) for t in cap["verification"]]
        for test in tests:
            if test["runner"] in companions:
                matches = [t for t in companions[test["runner"]][key]["tests"]
                           if t["path"] == test["path"] and t["case"] == test["case"]]
                require(len(matches) == 1, f"Missing or ambiguous companion result for {key}")
                test["result"] = matches[0]["result"]
        passed = [t["case"] for t in tests if t["result"] == "passed"]
        for test in tests:
            if test["result"] not in (UNCOLLECTED, "passed"):
                errors.append(f'{key}: {test["case"]} ({test["result"]})')
        lost = set(previous.get(key, {}).get("passed", [])) - set(passed)
        if lost:
            errors.append(f"{key} lost {sorted(lost)}")
        refs = [cap["requirement_source"], *cap["implementation"], *(t["path"] for t in tests)]
        journeys[key] = dict(name=cap["name"], criteria=cap["acceptance"], status=cap["status"], tests=tests, passed=passed,
                             affected=sorted(changes.intersection(refs)),
                             blocker=cap["limitations"], dimensions=cap["dimensions"])
    for key in previous.keys() - journeys.keys():
        errors.append(f"Removed {key}")
    if args.log and not any(t["result"] == "passed" for row in journeys.values() for t in row["tests"]):
        errors.append("No successful check for selected suite")
    defects = [g for g in gaps if g["classification"] == "confirmed defect" and g["status"] != "resolved"]
    for gap in defects:
        journeys[gap["capability"]]["status"] = "broken"
    observations = json.loads(args.manual.read_text()) if args.manual else []
    for item in observations:
        key = item["capability"]
        require(key in journeys, f"Unknown capability {key}")
        check_evidence.validate_manual(item, next(c for c in caps if c["id"] == key), sha)
        journeys[key].setdefault("manual", []).append(item)
    for cap in caps:
        row = journeys[cap["id"]]
        records = row.get("manual", [])
        if records and row["status"] == "implemented, runtime unverified":
            if any(item["result"] == "failed" for item in records):
                row["status"] = "verification blocked"
            elif (set(cap["platforms"]) == {item["platform"] for item in records}
                  and all(t["result"] == "passed" for t in row["tests"])):
                row["status"] = "verified operational"
    for key, row in journeys.items():
        if (previous.get(key, {}).get("status") == "verified operational"
                and row["status"] != "verified operational"):
            errors.append(f"{key} no longer verified")
    status = ("failed" if errors else "passed") if args.log else "not executed"

    def count(label):
        return sum(row["status"] == label for row in journeys.values())
    broken = count("broken")
    operational = count("verified operational")
    unverified = len(caps) - broken - operational
    report = dict(repository=repo, suite=args.suite, confirmed=defects, sha=sha, date=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  platforms=caps[0]["platforms"], total=len(caps), operational=operational,
                  unverified=unverified, partial=count("partially implemented"), missing=count("missing"), broken=broken,
                  configuration_dependent=count("configuration-dependent"),
                  regression=status, executed=bool(log.strip()), unstarted=unstarted, errors=errors, journeys=journeys, comparison=base,
                  previous_results="compared" if previous else "unavailable",
                  gaps=gaps, potential=inspect_sources(sources),
                  dimensions={d:[k for k,v in journeys.items() if d in v["dimensions"]] for d in DIMENSIONS})
    Path("functional-report.json").write_text(json.dumps(report, indent=2)+"\n")
    lines = [f"## {repo} Product Functional Assurance", f"{sha} · {report['date']}",
             f"{operational} verified, {unverified} runtime unverified, {broken} broken. Named {args.suite} checks {status}.",
             "Only named checks are counted. Other suites and live services remain unconfirmed.",
             "", "| Journey | Named checks passed / mapped | Changed references |","|---|---|---|"]
    for key, row in journeys.items():
        lines.append(f"| {key} | {len(row['passed'])} / {len(row['tests'])} | {len(row['affected'])} |")
    lines.append(f"Review candidates {len(report['potential'])}. See functional-report.json for limitations.")
    summary = "\n".join(lines)+"\n"
    publish(summary)
    if args.log and errors:
        raise SystemExit("\n".join(errors))


if __name__ == "__main__":
    main()
