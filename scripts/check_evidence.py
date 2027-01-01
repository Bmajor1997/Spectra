"""Judge a commit's combined functional report: each acceptance criterion, the last trusted report, the requirements.

    python3 scripts/check_evidence.py --expect node ui --jobs "$RESULTS"

Reads functional-report.json from check-functional.py --combine and adds to it. Fails on a regression, on a suite that
should have run and did not, and on a weakened contract that no commit explains. docs/FUNCTIONAL_ASSURANCE.md has more.
"""
import argparse
import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.request
import zipfile

INVENTORY = "docs/PRODUCT_CAPABILITIES.json"
REGISTER = "docs/FUNCTIONAL_GAPS.json"
MATRIX = "docs/FUNCTIONAL_ASSURANCE_REQUIREMENTS.json"
SURFACES = "docs/PRODUCT_SURFACES.json"
REPORT = "functional-report.json"
AUDIT = "functional-audit.yml"
ARTIFACT = "combined-functional-report"
REVIEW = "Review readiness"
SCHEMA = 2
COVERS = {"screen", "server", "storage", "access", "recovery", "service", "accessibility", "integration"}
# Which system each kind of check really runs on. Checks of one component or one server function prove no platform.
PLATFORM = {"device": "Android", "desktop": "Linux", "browser": "Web"}
WEBSITE_JOURNEY = "e2e/website.mjs"
CLASSES = ("IMPLEMENTED_VERIFIED", "IMPLEMENTED_RUNTIME_UNVERIFIED", "PARTIALLY_IMPLEMENTED", "MISSING",
           "BLOCKED_EXTERNAL", "NOT_APPLICABLE")
BLOCKING = {"regression", "missing evidence", "unauthorized change", "disconnected"}
ASSERTION = re.compile(r"\bassert\w*!?(?:\.\w+)*\s*\(|\bexpect\w*(?:\.\w+)?\s*\(|\bcheck\w*\s*\(|\bt\.assert\.")
MANUAL = "platform version device settings procedure expected observed reviewer evidence date".split()
LIMIT = 20_000_000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


# What a criterion can ask for, from no particular check to a journey in the built product.
LEVELS = [None, "contract", "component", "journey"]


def is_browser_journey(test):
    return test["path"] == WEBSITE_JOURNEY or test["path"].startswith("browser/")


def method(test):
    """How strong a check is: a journey in the built product, a component of it, or the logic on its own."""
    if test["runner"] in ("device", "desktop") or is_browser_journey(test):
        return "journey"
    return "component" if test["runner"] == "separate" else "contract"


def platform(test):
    return PLATFORM.get("browser" if is_browser_journey(test) else test["runner"])


def body(source, name):
    """One test's own text, up to the next test. Empty when the name is not a test's title."""
    start = re.search(r"(?:\b(?:test|it)(?:\.\w+)*\s*\(\s*[\"'`]" + re.escape(name) + r"[\"'`]|fn " + re.escape(name)
                      + r"\s*\()", source)
    if not start:
        return ""
    rest = source[start.end():]
    end = re.search(r"(?m)^\s*(?:(?:test|it)(?:\.\w+)*\s*\(|#\[(?:tokio::)?test)", rest)
    return rest[:end.start()] if end else rest


def validate_criteria(caps, gaps):
    """Each criterion has its own ID and its own checks, and no check is left without a criterion."""
    seen, texts = set(), set()
    waiting = {g["id"]: g for g in gaps if g["status"] != "resolved"}
    for cap in caps:
        own = set()
        for item in cap["acceptance"]:
            key = item["id"]
            require(re.fullmatch(re.escape(cap["id"]) + r"-A[1-9][0-9]*", key) and key not in seen, f"Invalid criterion {key}")
            text = " ".join(item["text"].split()).casefold()
            require(len(text) > 15 and text not in texts, f"{key}: empty or duplicate criterion")
            require(item["covers"] and set(item["covers"]) <= COVERS, f"{key}: unknown covers")
            require(set(item) <= {"id", "text", "covers", "method", "blocker"}, f"{key}: unknown field")
            seen.add(key)
            texts.add(text)
            own.add(key)
            tests = [t for t in cap["verification"] if key in t["criteria"]]
            if item.get("blocker"):
                require(waiting.get(item["blocker"], {}).get("capability") == cap["id"], f"{key}: no such open gap")
            else:
                require(tests, f"{key}: no verification")
                require(item["method"] in {method(t) for t in tests}, f"{key}: no {item['method']} check")
        for test in cap["verification"]:
            require(test["criteria"] and set(test["criteria"]) <= own, f"{cap['id']}: check without a criterion: {test['case']}")
            if test["runner"] not in ("device", "desktop"):
                text = body(Path(test["path"]).read_text(encoding="utf8"), test["case"])
                require(not text or ASSERTION.search(text), f"{test['case']}: asserts nothing")


def validate_manual(item, cap, sha):
    """A person's observation counts only for this commit, for every criterion, and with enough detail to repeat it."""
    require(item["sha"] == sha, "Manual evidence of another commit")
    require(set(item["criteria"]) == {a["id"] for a in cap["acceptance"]}, "Manual evidence must cover every criterion")
    require(item["result"] in ("passed", "failed") and item["platform"] in cap["platforms"], "Invalid manual result or platform")
    for field in MANUAL:
        require(item[field].strip(), f"Missing {field}")


def judge(cap, tests):
    """What this run proved about each criterion of one capability."""
    rows = []
    for item in cap["acceptance"]:
        mine = [t for t in tests if item["id"] in t["criteria"]]
        results = [t["result"] for t in mine]
        failed = [r for r in results if r not in ("passed", "not run")]
        result = ("blocked" if item.get("blocker") else "failed" if failed else "not run" if not results or "not run" in results else "passed")
        rows.append(dict(id=item["id"], text=item["text"], covers=item["covers"], result=result, method=item.get("method"),
                         platforms=sorted({platform(t) for t in mine if t["result"] == "passed"} - {None}),
                         tests=[t["case"] for t in mine], blocker=item.get("blocker")))
    return rows


# The last trusted report

class Github:
    """Reads this repository's own workflow runs. Nothing is written."""

    def __init__(self, repository, token):
        self.root = f"https://api.github.com/repos/{repository}/"
        self.headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
                        "User-Agent": "functional-assurance"}
        self.token = token

    def open(self, url, trusted=True):
        class Stay(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *_):
                return None
        headers = dict(self.headers, Authorization=f"Bearer {self.token}") if trusted else {"User-Agent": "functional-assurance"}
        for attempt in range(4):
            try:
                with urllib.request.build_opener(Stay).open(urllib.request.Request(url, headers=headers), timeout=30) as answer:
                    data = answer.read(LIMIT + 1)
                    require(len(data) <= LIMIT, "Answer too large")
                    return data
            except urllib.error.HTTPError as problem:
                # An artifact is kept on another host, which must not receive the token.
                if trusted and problem.code == 302:
                    require(problem.headers["Location"].startswith("https://"), "Unsafe redirect")
                    return self.open(problem.headers["Location"], trusted=False)
                if problem.code < 500 and problem.code != 429 or attempt == 3:
                    raise
            except urllib.error.URLError:
                if attempt == 3:
                    raise
            time.sleep(2 ** attempt)

    def json(self, path):
        return json.loads(self.open(self.root + path))

    def file(self, path):
        return self.open(self.root + path)

    def app_id(self, slug):
        return json.loads(self.open(f"https://api.github.com/apps/{slug}"))["id"]


def unusable(run, repository, workflow, branch):
    """Why a run's report cannot be trusted as a baseline, or None."""
    if run["repository"]["full_name"] != repository or (run["head_repository"] or {}).get("full_name") != repository:
        return "another repository"
    if run["path"].split("@")[0] != workflow:
        return "another workflow"
    if run["event"] not in ("push", "schedule", "workflow_dispatch") or run["head_branch"] != branch:
        return f"not a run of {branch}"
    if run["status"] != "completed" or run["conclusion"] != "success":
        return f"the run {run['conclusion'] or run['status']}"
    return None


def open_report(data, digest, sha, name):
    require(digest and "sha256:" + hashlib.sha256(data).hexdigest() == digest, "artifact does not match its digest")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        require(archive.namelist() == [REPORT] and archive.getinfo(REPORT).file_size <= LIMIT, "unexpected files")
        report = json.loads(archive.read(REPORT))
    require(report["suite"] == "combined" and report["sha"] == sha and report["repository"] == name, "report of another commit")
    require(report.get("schema", 1) in (1, SCHEMA) and report["journeys"], "unknown report format")
    for row in report["journeys"].values():
        require(all({"path", "case", "result"} <= set(t) for t in row["tests"]), "incomplete report")
    return report


def successful_runs(api, file, branch):
    """Newest first. A change that started long ago builds on a run far down this list."""
    for page in range(1, 11):
        runs = api.json(f"actions/workflows/{file}/runs?branch={branch}&status=success&per_page=100&page={page}")["workflow_runs"]
        yield from runs
        if len(runs) < 100:
            return


def published_by_us(api, creator, app):
    """This repository's own workflow, or the automation App that its settings name."""
    if creator["login"] == "github-actions[bot]":
        return True
    slug = re.fullmatch(r"([A-Za-z0-9-]+)\[bot\]", creator["login"])
    return bool(app and slug) and str(api.app_id(slug[1])) == app


def was_reviewed(api, sha, app=""):
    """Whether Review readiness accepted the pull request that produced this commit of the default branch."""
    for pull in api.json(f"commits/{sha}/pulls"):
        if pull["merged_at"] and pull["merge_commit_sha"] == sha:
            found = [s for s in api.json(f"commits/{pull['head']['sha']}/statuses?per_page=100") if s["context"] == REVIEW]
            # Newest first. Only the last word counts.
            return bool(found) and found[0]["state"] == "success" and published_by_us(api, found[0]["creator"], app)
    return None


def was_audited(api, branch, now=None):
    """Whether the weekly functional audit finished on the default branch in the last 15 days."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    try:
        runs = list(successful_runs(api, AUDIT, branch))
    except urllib.error.HTTPError as problem:
        if problem.code != 404:
            raise
        # GitHub knows a scheduled workflow only once it is on the default branch.
        return None
    for run in runs:
        if run["path"].split("@")[0] == f".github/workflows/{AUDIT}" and run["head_branch"] == branch and run["event"] in ("schedule", "workflow_dispatch"):
            return now - datetime.datetime.fromisoformat(run["created_at"]) < datetime.timedelta(days=15) or None
    return None


def find_baseline(api, repository, workflow, branch, name, is_ancestor):
    """The newest report of a successful run on the default branch that this commit builds on."""
    refused = []
    for run in successful_runs(api, workflow.rsplit("/", 1)[-1], branch):
        why = unusable(run, repository, workflow, branch) or (None if is_ancestor(run["head_sha"]) else "not an ancestor")
        if not why:
            kept = [a for a in api.json(f"actions/runs/{run['id']}/artifacts?name={ARTIFACT}")["artifacts"]
                    if a["name"] == ARTIFACT]
            if len(kept) != 1 or kept[0]["expired"]:
                why = "report expired or missing"
            else:
                try:
                    report = open_report(api.file(f"actions/artifacts/{kept[0]['id']}/zip"), kept[0]["digest"], run["head_sha"], name)
                    return report, dict(run=run["id"], sha=run["head_sha"], date=report["date"], refused=refused[:20])
                except (ValueError, KeyError, zipfile.BadZipFile) as problem:
                    why = str(problem)
        refused.append(f"{run['id']}: {why}")
    return None, dict(run=None, sha=None, refused=refused[:20])


# Comparison

def explained(key, reasons):
    """A commit gave a reason that names exactly this capability or criterion. Naming one never covers the other."""
    return any(re.search(r"(?<![\w-])" + re.escape(key) + r"(?![\w-])", reason) for reason in reasons)


def tests_of(cap):
    return {(t["path"], t["case"]) for t in cap["verification"]}


def compare_contracts(before, now, reasons):
    """What the product promises, compared with an earlier commit."""
    events = []

    def changed(key, detail, kind="requirement change"):
        events.append(dict(kind=f"authorized {kind}" if explained(key, reasons) else "unauthorized change", id=key, detail=detail))
    current = {c["id"]: c for c in now}
    for old in before:
        key, new = old["id"], current.get(old["id"])
        if not new:
            changed(key, "capability removed", "retirement")
            continue
        if new["criticality"] > old["criticality"]:
            changed(key, f"criticality lowered from {old['criticality']} to {new['criticality']}")
        for field in ("platforms", "dimensions", "implementation"):
            lost = sorted(set(old[field]) - set(new[field]))
            if lost:
                changed(key, f"{field} no longer covered: {', '.join(lost)}")
        gone = tests_of(old) - tests_of(new)
        for test in old["verification"]:
            if (test["path"], test["case"]) in gone:
                for name in test.get("criteria", [key]):
                    changed(name, f"check removed or renamed: {test['case']} ({test['path']})")
        # Reports and inventories from before criteria had IDs hold plain sentences.
        promised = {c["id"]: c for c in old["acceptance"] if isinstance(c, dict)}
        kept = {c["id"]: c for c in new["acceptance"]}
        for name, item in promised.items():
            if name not in kept:
                changed(name, "criterion removed")
                continue
            if " ".join(item["text"].split()) != " ".join(kept[name]["text"].split()):
                changed(name, f"criterion reworded from: {item['text']}")
            if set(item["covers"]) - set(kept[name]["covers"]) or LEVELS.index(item.get("method")) > LEVELS.index(kept[name].get("method")):
                changed(name, "criterion asks for less evidence")
            if kept[name].get("blocker") and not item.get("blocker"):
                changed(name, "criterion no longer verified")
            for test in old["verification"]:
                match = [t for t in new["verification"] if (t["path"], t["case"]) == (test["path"], test["case"])]
                if match and name in test["criteria"] and name not in match[0]["criteria"]:
                    changed(name, f"check no longer counts for it: {test['case']}")
        if old["status"] != new["status"]:
            events.append(dict(kind="configuration change", id=key, detail=f"{old['status']} is now {new['status']}"))
    known = {c["id"] for c in before}
    events += [dict(kind="new capability", id=key, detail=cap["name"]) for key, cap in current.items() if key not in known]
    return events


def compare_surfaces(before, found, reasons):
    """Screens, endpoints, commands and stored tables that lead nowhere, or that left the list since an earlier commit."""
    events = [dict(kind="disconnected", id=item.get("capability") or item["name"],
                   detail=f"{item['problem']}: {item['name']}" + (f" ({item['path']}:{item['line']})" if item.get("path") else ""))
              for item in found["broken"]]
    # What check-surfaces.mjs lists as gone is already above. Here the list itself was shortened.
    kept = {s["name"] for s in found["surfaces"]} | {item["name"] for item in found["broken"]}
    for group in before:
        lost = [name for name in group["surfaces"] if name not in kept]
        key = group.get("capability") or "PRODUCT_SURFACES"
        for name in lost:
            events.append(dict(kind="authorized requirement change" if explained(key, reasons) else "unauthorized change",
                               id=key, detail=f"no longer offered: {name}"))
    return events


def compare_results(report, baseline, chosen):
    """What passed before, compared with this run. A suite this change did not need keeps its earlier proof."""
    events = []
    now = dict(sha=report["sha"], date=report["date"])
    for key, row in report["journeys"].items():
        previous = (baseline or {"journeys": {}})["journeys"].get(key, {})
        old = {(t["path"], t["case"], t.get("runner")): t for t in previous.get("tests", [])}
        prior_criteria = {c["id"]: c for c in previous.get("criteria", []) if isinstance(c, dict)}
        unchanged = {c["id"] for c in row.get("criteria", [])
                     if c["id"] in prior_criteria and all(
                         c.get(field) == prior_criteria[c["id"]].get(field)
                         for field in ("text", "method", "covers", "blocker"))}
        for test in row["tests"]:
            earlier = old.get((test["path"], test["case"], test["runner"]), {})
            proof = earlier.get("proof") or (dict(sha=baseline["sha"], date=baseline["date"])
                                             if earlier.get("result") == "passed" else None)
            suite = "ui" if test["runner"] == "separate" else test["runner"]
            if test["result"] == "passed":
                test["proof"] = dict(now, criteria=test.get("criteria", []))
                if baseline and not proof:
                    events.append(dict(kind="newly verified", id=key, detail=test["case"]))
            elif test["result"] != "not run" or suite in report["suites"]:
                kind = "regression" if proof else "failed check"
                events.append(dict(kind=kind, id=key, detail=f"{test['case']}: {test['result']}"))
            elif suite in chosen:
                events.append(dict(kind="missing evidence", id=key, detail=f"{test['case']}: the {suite} suite left no result"))
            elif proof:
                # Never expand historical evidence through repeated partial runs.
                covered = proof.get("criteria", earlier.get("criteria", []) if earlier.get("result") == "passed" else [])
                test["proof"] = dict(proof, criteria=sorted(unchanged.intersection(covered, test.get("criteria", []))))
            else:
                events.append(dict(kind="newly unverified", id=key, detail=test["case"]))
        lost = set() if not baseline else {platform(dict(t, runner=t.get("runner", ""))) for t in old.values() if t["result"] == "passed" or t.get("proof")}
        lost -= {platform(t) for t in row["tests"] if t.get("proof")} | {None}
        for name in sorted(lost):
            events.append(dict(kind="regression", id=key, detail=f"no longer verified on {name}"))
    return events


# Requirements

def validate_matrix(rows, caps, gaps, controls):
    ids = [r["id"] for r in rows]
    require(ids and len(ids) == len(set(ids)), "Requirement IDs must be unique")
    known = {c["id"] for c in caps}
    criteria = {a["id"] for c in caps for a in c["acceptance"]}
    waiting = {g["id"]: g for g in gaps if g["status"] != "resolved"}
    require({r["section"] for r in rows} == set(range(1, 37)), "Every section needs a requirement")
    for row in rows:
        key = row["id"]
        require(re.fullmatch(r"[A-Z]+-REQ-[0-9]{2}-[0-9]{2}", key) and int(key[-5:-3]) == row["section"], key)
        for field in ("obligation", "done_when", "evidence"):
            require(row[field].strip(), f"{key}: missing {field}")
        require("classification" not in row, f"{key}: results are worked out from evidence, never written down")
        if row.get("not_applicable"):
            require(len(row["not_applicable"]) > 30 and not row["verification"], f"{key}: explain why it does not apply")
            continue
        require(set(row["capabilities"]) <= known, f"{key}: unknown capability")
        for path in row["implementation"]:
            require(Path(path).exists(), f"{key}: no such file {path}")
        for ref in row["verification"]:
            kind, _, name = ref.partition(":")
            require((kind == "criterion" and name in criteria) or (kind == "capability" and name in known)
                    or (kind == "control" and name in controls) or (kind == "job" and name)
                    or (kind == "journey" and name in known) or (kind == "event" and name in ("baseline", "review", "audit", "performance")) or (kind == "surfaces" and name in ("listed", "connected")), f"{key}: unknown reference {ref}")
        for name in row.get("blockers", []):
            require(name in waiting and waiting[name]["classification"] == "verification blocker"
                    and waiting[name].get("owner_action"), f"{key}: {name} names no owner action")
        require(row["verification"] or row.get("blockers") or row["remaining"], f"{key}: nothing verifies it")


def classify(row, proved):
    """A requirement's state, from what this run proved. proved(reference) is True, False (failed) or None (not run)."""
    if row.get("not_applicable"):
        return "NOT_APPLICABLE"
    results = [proved(ref) for ref in row["verification"]]
    if False in results or row["remaining"] and results:
        return "PARTIALLY_IMPLEMENTED"
    if row["remaining"]:
        return "MISSING"
    if None in results:
        return "IMPLEMENTED_RUNTIME_UNVERIFIED"
    return "BLOCKED_EXTERNAL" if row.get("blockers") else "IMPLEMENTED_VERIFIED"


def prover(report, jobs, controls, surfaces):
    criteria = {c["id"]: c["result"] for row in report["journeys"].values() for c in row["criteria"]}

    def covered(row, name):
        checks = [t for t in row["tests"] if name in t["criteria"]]
        return bool(checks) and all(name in t.get("proof", {}).get("criteria", []) for t in checks)

    fresh = {c["id"]: covered(row, c["id"])
             for row in report["journeys"].values() for c in row["criteria"]}

    def criterion(name):
        if criteria[name] == "passed" or criteria[name] == "not run" and fresh[name]:
            return True
        return False if criteria[name] == "failed" else None

    def proved(ref):
        kind, _, name = ref.partition(":")
        if kind == "criterion":
            return criterion(name)
        if kind == "capability":
            results = [criterion(c["id"]) for c in report["journeys"][name]["criteria"] if not c["blocker"]]
            return False if False in results else None if None in results else True
        if kind == "journey":
            tests = [t for t in report["journeys"][name]["tests"] if method(t) == "journey"]
            return False if not tests or any(t["result"] not in ("passed", "not run") for t in tests) else all(t.get("proof") for t in tests) or None
        if kind == "control":
            return {"passed": True, "failed": False}.get(controls.get(name))
        if kind == "surfaces":
            return surfaces and not surfaces["broken" if name == "connected" else "unlisted"]
        if kind == "event" and name in ("audit", "performance"):
            return report["baseline"].get("audited") if name == "audit" else report.get("performance") and not report["performance"]["problems"]
        if kind == "event":
            return True if report["baseline"]["sha"] and (name == "baseline" or report["baseline"].get("reviewed")) else None
        return {"success": True, "failure": False}.get(jobs.get(name, {}).get("result"))
    return proved


def analyze(caps, gaps, report, events, surfaces):
    """What is still missing, one line for each cause. Only the register confirms a defect."""
    found = {}
    covered = {}
    for gap in gaps:
        if gap["status"] != "resolved":
            kind = f"confirmed {gap['severity']} defect" if gap["classification"] == "confirmed defect" else "verification blocker"
            found[(kind, gap["id"])] = gap["journey"]
            for key in (gap["capability"], *gap.get("also", [])):
                covered.setdefault(key, set()).update(gap.get("platforms", []))
        if gap["status"] == "returned":
            found[("returned", gap["id"])] = gap["journey"]
    for cap in caps:
        row = report["journeys"][cap["id"]]
        if not any(method(t) == "journey" for t in row["tests"]):
            found[("no journey in the built product", cap["id"])] = cap["name"]
        proved = {platform(t) for t in row["tests"] if t.get("proof")}
        for name in cap["platforms"]:
            if name not in proved | covered.get(cap["id"], set()):
                found[("no evidence on a platform", f"{cap['id']} {name}")] = "No journey ran there and no gap records it"
        for item in row["criteria"]:
            if item["result"] == "failed":
                found[("criterion failed", item["id"])] = item["text"]
    for name in surfaces["unlisted"] if surfaces else ():
        found[("new surface without a place in the list", name)] = f"Add it to {SURFACES}"
    for item in surfaces["candidates"] if surfaces else ():
        found[(f"to review: {item['rule']}", f"{item.get('path', '')}:{item.get('line', '')}")] = item["text"]
    for item in surfaces["decisions"] if surfaces else ():
        found[(item["kind"], ", ".join(item["surfaces"]))] = item["reason"]
    for item in (report.get("performance") or {}).get("measured", ()):
        if item["result"].startswith("to review"):
            found[("performance to review", item["name"])] = item["result"]
    for event in events:
        if event["kind"] in BLOCKING:
            found.setdefault((event["kind"], event["id"]), event["detail"])
    return [dict(kind=kind, id=key, detail=detail) for (kind, key), detail in sorted(found.items())]


def summarize(report, rows):
    base = report["baseline"]
    done = report["requirements"]["counts"]
    applicable = sum(done.values()) - done["NOT_APPLICABLE"]
    criteria = [c for row in report["journeys"].values() for c in row["criteria"]]

    def many(value, of=None):
        return sum((c["result"] if of is None else c[of]) == value for c in criteria)
    lines = [f"## {report['repository']}: criteria, requirements and changes",
             f"Acceptance criteria: {many('passed')} of {len(criteria)} passed in this run, {many('failed')} failed, "
             f"{many('not run')} not run, {many('blocked')} blocked. {many('journey', 'method')} need a journey in the built product.",
             f"Framework requirements: {done['IMPLEMENTED_VERIFIED']} of {applicable} applicable verified. This measures the "
             "framework, not the product.",
             f"Compared with run {base['run']} ({base['sha'][:8]}, {base['date'][:10]})." if base["sha"] else
             "No trusted earlier report was found, so results were not compared. This run can become the first one."]
    important = [e for e in report["changes"] if e["kind"] not in ("newly verified", "new capability", "newly unverified")]
    for title, items in (("Changes", important), ("Gaps", report["analysis"])):
        if items:
            lines += ["", f"| {title} | ID | Detail |", "|---|---|---|",
                      *(f"| {i['kind']} | {i['id']} | {i['detail'].replace('|', '/')} |" for i in items)]
    open_rows = [r for r in rows if r["classification"] not in ("IMPLEMENTED_VERIFIED", "NOT_APPLICABLE")]
    if open_rows:
        lines += ["", "| Requirement not verified | State | Remaining |", "|---|---|---|",
                  *(f"| {r['id']} {r['obligation']} | {r['classification']} | "
                    f"{r['remaining'] or ', '.join(r.get('blockers', [])) or 'no result in this run'} |" for r in open_rows)]
    return "\n".join(lines) + "\n"


def same_checks(report, caps):
    """The report holds exactly the checks this checkout lists, and a result only where its suite ran."""
    require(set(report["journeys"]) == {cap["id"] for cap in caps}, "The report lists other capabilities than this checkout")
    for cap in caps:
        tests = report["journeys"][cap["id"]]["tests"]
        listed, found = (sorted((t["path"], t["case"], t["runner"]) for t in part) for part in (cap["verification"], tests))
        require(listed == found, f"The report lists other checks for {cap['id']} than this checkout")
        for test in tests:
            suite = "ui" if test["runner"] == "separate" else test["runner"]
            require(test["result"] == "not run" or suite in report["suites"], f"{test['case']} has a result, but its suite {suite} did not run")


def evaluate(report, caps, gaps, rows, *, before, baseline, source, reasons, expected, jobs, controls, surfaces=None, listed=()):
    """Adds everything above to the combined report. Returns the events that must stop a merge."""
    same_checks(report, caps)
    for cap in caps:
        row = report["journeys"][cap["id"]]
        by_name = {(t["path"], t["case"]): t["criteria"] for t in cap["verification"]}
        for test in row["tests"]:
            test["criteria"] = by_name[test["path"], test["case"]]
        row["criteria"] = judge(cap, row["tests"])
        row["failed"] = [t["case"] for t in row["tests"] if t["result"] not in ("passed", "not run")]
        row["not_run"] = [t["case"] for t in row["tests"] if t["result"] == "not run"]
        row["platforms"] = cap["platforms"]
    events = compare_contracts(before, caps, reasons) + compare_results(report, baseline, expected)
    if surfaces:
        events += compare_surfaces(listed, surfaces, reasons)
    report.update(schema=SCHEMA, baseline=source, changes=events, analysis=analyze(caps, gaps, report, events, surfaces))
    proved = prover(report, jobs, controls, surfaces)
    judged = [dict(row, classification=classify(row, proved)) for row in rows]
    report["requirements"] = dict(counts={name: sum(r["classification"] == name for r in judged) for name in CLASSES}, rows=judged)
    return [e for e in events if e["kind"] in BLOCKING or e["kind"] == "failed check"], summarize(report, judged)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--expect", nargs="+", required=True, help="Suites this run had to finish")
    cli.add_argument("--jobs", default="{}", help="Results of this run's jobs")
    cli.add_argument("--controls", type=Path, required=True, help="Results of the checks on these scripts themselves")
    cli.add_argument("--surfaces", type=Path, required=True, help="What check-surfaces.mjs found in this commit")
    cli.add_argument("--performance", type=Path, help="What check_performance.mjs measured in this commit")
    cli.add_argument("--workflow", required=True)
    cli.add_argument("--branch", default="main")
    args = cli.parse_args()
    report = json.loads(Path(REPORT).read_text())
    caps, gaps, rows = (json.loads(Path(name).read_text()) for name in (INVENTORY, REGISTER, MATRIX))
    controls = json.loads(args.controls.read_text())
    report["performance"] = json.loads(args.performance.read_text()) if args.performance else None
    validate_matrix(rows, caps, gaps, controls)
    require(report["sha"] == git("rev-parse", "HEAD"), "The report belongs to another commit")
    compared = os.environ["COMPARISON_SHA"]
    if not re.fullmatch("[0-9a-f]{40}", compared) or set(compared) == {"0"}:
        compared = git("rev-parse", "HEAD^")

    def is_ancestor(sha):
        return subprocess.run(["git", "merge-base", "--is-ancestor", sha, compared], capture_output=True).returncode == 0
    repository = os.environ["GITHUB_REPOSITORY"]
    api = Github(repository, os.environ["GITHUB_TOKEN"])
    baseline, source = find_baseline(api, repository, args.workflow, args.branch,
                                     report["repository"], is_ancestor)
    source["reviewed"] = was_reviewed(api, source["sha"], os.getenv("AUTOMATION_APP_ID", "")) if source["sha"] else None
    source["audited"] = was_audited(api, args.branch)
    since = source["sha"] or compared
    before = json.loads(git("show", f"{since}:{INVENTORY}"))
    listed = json.loads(git("show", f"{since}:{SURFACES}"))["groups"] if git("ls-tree", since, SURFACES) else []
    reasons = re.findall(r"(?mi)^Safeguard-Change:[ \t]*(\S.*)$", git("log", "--format=%B", f"{since}..HEAD"))
    stop, summary = evaluate(report, caps, gaps, rows, before=before, baseline=baseline, source=source, reasons=reasons,
                             expected=args.expect, jobs=json.loads(args.jobs), controls=controls,
                             surfaces=json.loads(args.surfaces.read_text()), listed=listed)
    report["assessed"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    Path(REPORT).write_text(json.dumps(report, indent=2) + "\n")
    print(summary)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
            stream.write(summary)
    if stop:
        raise SystemExit("\n".join(f"{e['kind']}: {e['id']}: {e['detail']}" for e in stop))


if __name__ == "__main__":
    main()
