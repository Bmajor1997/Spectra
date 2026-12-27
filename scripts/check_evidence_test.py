"""Shows that check_evidence.py notices what it should. Uses made-up reports only: no network and no app.

python3 scripts/check_evidence_test.py --save controls.json   also keeps each result for the requirement matrix.
"""
import copy
import datetime
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import textwrap
import unittest
import urllib.error
import zipfile

import check_evidence as ev

REPO = "owner/product"
WORKFLOW = ".github/workflows/assurance.yml"
OLD, NEW = "a" * 40, "b" * 40


def product():
    """Two capabilities: one checked by its logic and in the installed app, one by its logic only."""
    def check(path, case, runner, *criteria):
        return dict(path=path, case=case, runner=runner, criteria=list(criteria))

    def cap(key, name, texts, checks, platforms):
        criteria = [dict(id=f"{key}-A{i}", text=text, covers=["storage"], method=method) for i, (text, method) in enumerate(texts, 1)]
        return dict(id=key, name=name, criticality="P0", platforms=platforms, dimensions=["persistence"], implementation=["a.js"],
                    status="implemented, runtime unverified", acceptance=criteria, verification=checks)
    return [cap("X-SAVE-001", "Save a note", [("A note is still there after a restart", "journey"), ("A failed save says so", "contract")],
                [check("journeys.py", "keeps a note", "device", "X-SAVE-001-A1"), check("a.test.js", "reports it", "node", "X-SAVE-001-A2")],
                ["Android"]),
            cap("X-READ-001", "Read a note", [("A note opens with its own text", "contract")],
                [check("b.test.js", "opens it", "node", "X-READ-001-A1")], ["Android"])]


def combined(caps, sha=NEW, suites=("node", "device"), **results):
    tests = {c["id"]: dict(name=c["name"], tests=[
        dict(path=t["path"], case=t["case"], runner=t["runner"],
             result=results.get(t["case"].replace(" ", "_"), "passed" if t["runner"] in suites else "not run"))
        for t in c["verification"]]) for c in caps}
    return dict(repository="Product", suite="combined", sha=sha, date="2026-01-01T00:00:00", suites=list(suites), journeys=tests)


def matrix():
    return [dict(id="X-REQ-12-01", section=12, obligation="Data survives a restart", done_when="Its checks pass", evidence="Results",
                 capabilities=["X-SAVE-001"], implementation=[], verification=["capability:X-SAVE-001"], remaining="")]


def run(caps=None, before=None, baseline=True, report=None, reasons=(), expected=("node", "device"), gaps=(), rows=None, jobs=None, surfaces=None, listed=()):
    """One comparison. Returns what stops the merge, the events and the whole report."""
    caps = caps or product()
    before = before or product()
    earlier = None
    if baseline:
        earlier = combined(before, OLD)
    report = report or combined(caps)
    source = dict(run=1 if baseline else None, sha=OLD if baseline else None, date="2026-01-01", refused=[])
    stop, summary = ev.evaluate(report, caps, list(gaps), rows or matrix(), before=before, baseline=earlier, source=source,
                                reasons=list(reasons), expected=list(expected), jobs=jobs or {}, controls={}, surfaces=surfaces, listed=listed)
    return stop, report, summary


def kinds(events):
    return {(e["kind"], e["id"]) for e in events}


class Api:
    """Stands in for GitHub."""

    def __init__(self, report=None, *, digest=None, expired=False, names=(ev.REPORT,), **run_fields):
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            for name in names:
                archive.writestr(name, json.dumps(report or combined(product(), OLD)))
        self.data = content.getvalue()
        self.run = dict(dict(id=7, repository={"full_name": REPO}, head_repository={"full_name": REPO}, path=WORKFLOW, event="push",
                             head_branch="main", status="completed", conclusion="success", head_sha=OLD), **run_fields)
        self.artifact = dict(id=9, name=ev.ARTIFACT, expired=expired, digest=digest or "sha256:" + hashlib.sha256(self.data).hexdigest())

    def json(self, path):
        if "artifacts" in path:
            return {"artifacts": [self.artifact]}
        return {"workflow_runs": [self.run] if path.endswith("&page=1") else []}

    def file(self, _):
        return self.data


def baseline_from(api, is_ancestor=lambda _: True):
    return ev.find_baseline(api, REPO, WORKFLOW, "main", "Product", is_ancestor)


class Controls(unittest.TestCase):
    def test_an_unchanged_product_passes(self):
        stop, report, _ = run()
        self.assertEqual((stop, report["changes"]), ([], []))
        # Reading is checked by its logic alone, which proves no platform, and the report says so.
        self.assertEqual(kinds(report["analysis"]), {("no evidence on a platform", "X-READ-001 Android"), ("no journey in the built product", "X-READ-001")})
        self.assertEqual([c["result"] for row in report["journeys"].values() for c in row["criteria"]], ["passed"] * 3)

    # Contract

    def test_every_criterion_needs_its_own_check(self):
        caps = json.loads(Path(ev.INVENTORY).read_text())
        gaps = json.loads(Path(ev.REGISTER).read_text())
        ev.validate_criteria(caps, gaps)

        def no_check(cap):
            for test in cap["verification"]:
                test["criteria"] = [cap["acceptance"][0]["id"]]

        def no_criterion(cap):
            cap["verification"][0]["criteria"] = []

        def unknown(cap):
            cap["verification"][0]["criteria"] = ["RELISH-NONE-001-A1"]

        def same_id(cap):
            cap["acceptance"][1]["id"] = cap["acceptance"][0]["id"]

        def same_text(cap):
            cap["acceptance"][1]["text"] = cap["acceptance"][0]["text"].upper()

        def passing(cap):
            cap["acceptance"][0]["result"] = "passed"

        def closed_gap(cap):
            cap["acceptance"][0]["blocker"] = "EVIDENCE-NONE"
        for change in (no_check, no_criterion, unknown, same_id, same_text, passing, closed_gap):
            changed = copy.deepcopy(caps)
            change(next(c for c in changed if len(c["acceptance"]) > 1))
            with self.subTest(change.__name__), self.assertRaises(ValueError):
                ev.validate_criteria(changed, gaps)

    def test_a_check_without_an_assertion_is_noticed(self):
        source = 'test("opens", () => {\n  open();\n});\ntest("saves", () => {\n  assert.equal(1, 1);\n});\n'
        self.assertIsNone(ev.ASSERTION.search(ev.body(source, "opens")))
        self.assertIsNotNone(ev.ASSERTION.search(ev.body(source, "saves")))

    def test_one_passing_check_does_not_cover_another_criterion(self):
        _, report, _ = run(report=combined(product(), reports_it="failed"))
        self.assertEqual([c["result"] for c in report["journeys"]["X-SAVE-001"]["criteria"]], ["passed", "failed"])

    def test_a_removed_capability_needs_a_reason(self):
        caps = product()[1:]
        rows = [dict(matrix()[0], capabilities=[], verification=["capability:X-READ-001"])]
        stop, _, _ = run(caps, rows=rows)
        self.assertEqual(kinds(stop), {("unauthorized change", "X-SAVE-001")})
        stop, report, _ = run(caps, rows=rows, reasons=["the owner retired X-SAVE-001 in issue 5"])
        self.assertEqual(stop, [])
        self.assertIn(("authorized retirement", "X-SAVE-001"), kinds(report["changes"]))

    def test_a_weakened_criterion_needs_a_reason(self):
        def reword(cap):
            cap["acceptance"][0]["text"] = "A note is probably still there"

        def drop(cap):
            cap["acceptance"].pop(0)
            cap["verification"].pop(0)

        def easier(cap):
            cap["acceptance"][0]["method"] = "contract"

        def unlink(cap):
            cap["verification"][0]["criteria"] = ["X-SAVE-001-A2"]

        def lower(cap):
            cap["criticality"] = "P1"

        def fewer_platforms(cap):
            cap["platforms"] = ["Web"]
        # A criterion is explained by its own ID, a capability by its own. Neither reason covers the other.
        for change, right, wrong in ((reword, "X-SAVE-001-A1", "X-SAVE-001"), (drop, "X-SAVE-001-A1", "X-SAVE-001"), (easier, "X-SAVE-001-A1", "X-SAVE-001-A2"),
                                     (unlink, "X-SAVE-001-A1", "X-SAVE-001"), (lower, "X-SAVE-001", "X-SAVE-001-A1"),
                                     (fewer_platforms, "X-SAVE-001", "X-SAVE-001-A1")):
            caps = product()
            change(caps[0])
            with self.subTest(change.__name__):
                for reasons in ([], [f"agreed for {wrong}"]):
                    self.assertIn("unauthorized change", {k for k, _ in kinds(run(caps, reasons=reasons)[0])})
                self.assertNotIn("unauthorized change", {k for k, _ in kinds(run(caps, reasons=[f"agreed for {right}"])[0])})

    def test_a_lower_level_of_evidence_needs_a_reason(self):
        levels = [None, "contract", "component", "journey"]
        for i, old in enumerate(levels):
            for j, new in enumerate(levels):
                before, caps = product(), product()
                before[0]["acceptance"][0]["method"], caps[0]["acceptance"][0]["method"] = old, new
                with self.subTest(old=old, new=new):
                    self.assertEqual(("unauthorized change", "X-SAVE-001-A1") in kinds(run(caps, before=before)[0]), j < i)

    def test_a_deleted_or_renamed_check_needs_a_reason(self):
        for name in (None, "keeps every note"):
            caps = product()
            if name:
                caps[0]["verification"][0]["case"] = name
            else:
                caps[0]["verification"].pop(0)
            with self.subTest(name=name):
                self.assertIn(("unauthorized change", "X-SAVE-001-A1"), kinds(run(caps)[0]))
                self.assertNotIn("unauthorized change", {k for k, _ in kinds(run(caps, reasons=["renamed for X-SAVE-001-A1"])[0])})

    def test_a_reason_must_name_what_it_explains(self):
        caps = product()[1:]
        rows = [dict(matrix()[0], capabilities=[], verification=["capability:X-READ-001"])]
        for reason in ("tidied the tests", "changed X-READ-001", "changed X-SAVE-0012"):
            with self.subTest(reason):
                self.assertTrue(run(caps, rows=rows, reasons=[reason])[0])

    def test_a_reason_never_excuses_a_failed_check(self):
        stop, _, _ = run(report=combined(product(), keeps_a_note="failed"), reasons=["agreed for X-SAVE-001"])
        self.assertIn(("regression", "X-SAVE-001"), kinds(stop))

    # Results

    def test_passed_to_failed_or_skipped_is_a_regression(self):
        for result in ("failed", "missing or ambiguous", "skipped"):
            with self.subTest(result):
                self.assertIn(("regression", "X-SAVE-001"), kinds(run(report=combined(product(), reports_it=result))[0]))

    def test_losing_a_platform_is_a_regression(self):
        caps = product()
        caps[0]["verification"].pop(0)
        caps[0]["acceptance"].pop(0)
        stop, _, _ = run(caps, reasons=["agreed for X-SAVE-001-A1"])
        self.assertEqual([e["detail"] for e in stop], ["no longer verified on Android"])

    def test_prior_success_cannot_prove_a_new_criterion_on_a_skipped_suite(self):
        old = product()
        _, prior, _ = run(old, baseline=False)
        caps = product()
        name = "X-SAVE-001-A3"
        caps[0]["acceptance"].append(dict(caps[0]["acceptance"][0], id=name,
                                         text="Deletion survives another restart"))
        caps[0]["verification"][0]["criteria"].append(name)
        rows = [dict(matrix()[0], verification=["criterion:" + name])]
        for sha in ("c" * 40, "d" * 40):
            current = combined(caps, sha=sha, suites=("node",))
            ev.evaluate(current, caps, [], rows, before=old, baseline=prior,
                        source=dict(run=1, sha=prior["sha"], date=prior["date"], refused=[]),
                        reasons=[], expected=["node"], jobs={}, controls={})
            self.assertEqual(current["requirements"]["counts"]["IMPLEMENTED_RUNTIME_UNVERIFIED"], 1)
            proved = ev.prover(current, {}, {}, None)
            self.assertTrue(proved("criterion:X-SAVE-001-A1"))
            self.assertIsNone(proved("criterion:" + name))
            prior, old = current, caps
        self.assertEqual(run(caps, rows=rows)[1]["requirements"]["counts"]["IMPLEMENTED_VERIFIED"], 1)

    def test_legacy_evidence_only_covers_matching_criteria_and_runners(self):
        caps = product()
        for change in ("unchanged", "text", "runner", "unattributed"):
            _, prior, _ = run(caps, baseline=False)
            original = prior["journeys"]["X-SAVE-001"]
            test = original["tests"][0]
            test["proof"].pop("criteria")
            if change == "text":
                original["criteria"][0]["text"] = "A different promise"
            elif change == "runner":
                test["runner"] = "node"
            elif change == "unattributed":
                test["result"] = "not run"
            current = combined(caps, suites=("node",))
            ev.evaluate(current, caps, [], matrix(), before=caps, baseline=prior,
                        source=dict(run=1, sha=prior["sha"], date=prior["date"], refused=[]),
                        reasons=[], expected=["node"], jobs={}, controls={})
            proved = ev.prover(current, {}, {}, None)
            with self.subTest(change=change):
                self.assertIs(proved("criterion:X-SAVE-001-A1"), True if change == "unchanged" else None)

    def test_a_suite_that_should_have_run_is_not_success(self):
        for baseline in (True, False):
            stop, _, _ = run(report=combined(product(), suites=("node",)), baseline=baseline)
            self.assertIn(("missing evidence", "X-SAVE-001"), kinds(stop))

    def test_a_suite_this_change_did_not_need_keeps_its_earlier_proof(self):
        stop, report, _ = run(report=combined(product(), suites=("node",)), expected=("node",))
        test = report["journeys"]["X-SAVE-001"]["tests"][0]
        self.assertEqual((stop, test["result"], test["proof"]["sha"]), ([], "not run", OLD))
        # The proof is handed on, so a partial run cannot replace a complete one, and its age stays visible.
        later = combined(product(), "c" * 40, suites=("node",))
        ev.compare_results(later, report, ("node",))
        self.assertEqual(later["journeys"]["X-SAVE-001"]["tests"][0]["proof"]["sha"], OLD)
        failed = combined(product(), "c" * 40, keeps_a_note="failed")
        self.assertIn("regression", {e["kind"] for e in ev.compare_results(failed, report, ("node", "device"))})

    def test_without_earlier_proof_a_suite_that_did_not_run_proves_nothing(self):
        stop, report, _ = run(report=combined(product(), suites=("node",)), expected=("node",), baseline=False)
        self.assertEqual(stop, [])
        self.assertIn(("newly unverified", "X-SAVE-001"), kinds(report["changes"]))
        self.assertIn(("no evidence on a platform", "X-SAVE-001 Android"), kinds(report["analysis"]))
        self.assertEqual(report["requirements"]["counts"]["IMPLEMENTED_RUNTIME_UNVERIFIED"], 1)

    def test_new_work_is_reported_and_never_blocks(self):
        stop, report, _ = run(before=product()[:1])
        self.assertEqual(stop, [])
        self.assertLessEqual({("new capability", "X-READ-001"), ("newly verified", "X-READ-001")}, kinds(report["changes"]))

    def test_an_incomplete_manual_record_is_refused(self):
        cap = product()[0]
        record = dict({field: "x" for field in ev.MANUAL}, sha=NEW, criteria=[a["id"] for a in cap["acceptance"]], result="passed",
                      platform="Android")
        ev.validate_manual(record, cap, NEW)
        for change in (dict(sha=OLD), dict(criteria=record["criteria"][:1]), dict(result="maybe"), dict(platform="Web"),
                       *(({field: " "}) for field in ev.MANUAL)):
            with self.subTest(**change), self.assertRaises(ValueError):
                ev.validate_manual(dict(record, **change), cap, NEW)

    # Baseline

    def test_a_trusted_report_is_found_and_used(self):
        report, source = baseline_from(Api())
        self.assertEqual((report["sha"], source["sha"], source["refused"]), (OLD, OLD, []))

    def test_an_older_trusted_report_is_found_behind_many_newer_runs(self):
        class Busy(Api):
            def json(self, path):
                if "artifacts" in path:
                    return super().json(path)
                newer = dict(self.run, id=8, head_sha=NEW)
                return {"workflow_runs": [newer] * 100 if path.endswith("&page=1") else [self.run]}
        self.assertEqual(baseline_from(Busy(), lambda sha: sha == OLD)[1]["sha"], OLD)

    def test_only_an_accepted_review_proves_a_review(self):
        class Reviewed(Api):
            def __init__(self, *states, merged=OLD, login="github-actions[bot]"):
                self.statuses = [dict(context=ev.REVIEW, state=state, creator=dict(login=login)) for state in states]
                self.pull = dict(merged_at="2026-01-01", merge_commit_sha=merged, head=dict(sha=NEW))

            def json(self, path):
                return self.statuses if "/statuses" in path else [self.pull]
        self.assertTrue(ev.was_reviewed(Reviewed("success"), OLD))
        self.assertTrue(ev.was_reviewed(Reviewed("success", "failure"), OLD))
        for api in (Reviewed("pending", "success"), Reviewed(), Reviewed("success", login="someone"), Reviewed("success", merged=NEW)):
            self.assertFalse(ev.was_reviewed(api, OLD))

    def test_a_review_may_come_from_the_configured_app_only(self):
        class Published(Api):
            def __init__(self, login):
                self.login = login

            def json(self, path):
                if "/statuses" in path:
                    return [dict(context=ev.REVIEW, state="success", creator=dict(login=self.login))]
                return [dict(merged_at="2026-01-01", merge_commit_sha=OLD, head=dict(sha=NEW))]

            def app_id(self, slug):
                return dict(helper=77, other=78)[slug]
        self.assertTrue(ev.was_reviewed(Published("helper[bot]"), OLD, "77"))
        for login, app in (("helper[bot]", ""), ("other[bot]", "77"), ("helper", "77")):
            with self.subTest(login=login, app=app):
                self.assertFalse(ev.was_reviewed(Published(login), OLD, app))

    def test_only_a_recent_audit_of_main_counts(self):
        class Audited(Api):
            def __init__(self, *runs):
                self.found = list(runs)

            def json(self, path):
                return dict(workflow_runs=self.found)
        now = datetime.datetime(2026, 2, 1, tzinfo=datetime.timezone.utc)
        audit = dict(path=f".github/workflows/{ev.AUDIT}", head_branch="main", event="schedule", created_at="2026-01-28T09:00:00Z")
        self.assertTrue(ev.was_audited(Audited(audit), "main", now))
        for change in (dict(created_at="2026-01-10T09:00:00Z"), dict(path=".github/workflows/other.yml"), dict(head_branch="other"), dict(event="pull_request")):
            with self.subTest(**change):
                self.assertFalse(ev.was_audited(Audited(dict(audit, **change)), "main", now))
        self.assertFalse(ev.was_audited(Audited(), "main", now))
        # Before the workflow is on the default branch, GitHub does not know it.
        for code, unknown in ((404, True), (403, False)):
            class Absent:
                def json(self, _path, code=code):
                    raise urllib.error.HTTPError("https://api.github.com", code, "", {}, None)
            if unknown:
                self.assertIsNone(ev.was_audited(Absent(), "main", now))
            else:
                self.assertRaises(urllib.error.HTTPError, ev.was_audited, Absent(), "main", now)

    def test_the_weekly_audit_can_only_report(self):
        workflow = Path(f".github/workflows/{ev.AUDIT}").read_text()
        jobs = dict(zip(*[iter(re.split(r"(?m)^  (prepare|audit|publish):$", workflow.split("\njobs:\n")[1])[1:])] * 2))
        self.assertNotRegex(workflow, r"(?m)^[^#\n]*: write\b")
        self.assertIn("\npermissions: {}\n", workflow)
        self.assertEqual([name for name, text in jobs.items() if "secrets." in text], ["audit"])
        self.assertIn("environment: claude-review", jobs["audit"])
        script = Path(".github/reviewer/review.sh").read_text()
        for flag in ("--restricted", "--safe-mode", "--strict-mcp-config", "--permission-mode dontAsk", "--tools 'Read,Grep,Glob'"):
            self.assertIn(flag, script)
        # The code that writes the summary, as shipped, with text that tries to get out of its cell.
        code = textwrap.dedent(jobs["publish"].split("<<'NODE'\n")[1].split("\n          NODE")[0])
        code = code.split("const result =")[0] + "console.log(audit_summary(JSON.parse(process.argv[1])));"
        found = dict(priority="P1", kind="missing evidence", capability="X-1", path="a.js", line=3, title="<img src=x> | [a](https://x.test) @someone", steps="a\nb", correction="c")

        def shown(**change):
            result = dict(summary="Read it.", findings=[dict(found, **change)])
            return subprocess.run(["node", "-e", code, json.dumps(result)], capture_output=True, text=True)
        text = shown().stdout
        self.assertIn("| P1 | missing evidence | X-1 | a.js:3 |", text)
        for hostile in ("<img", "](", "://", "@someone"):
            self.assertNotIn(hostile, text)
        self.assertNotEqual(shown(priority="P9").returncode, 0)

    def test_a_slow_result_is_a_hint_and_an_incomplete_baseline_an_error(self):
        script = """
          import { check_baselines, compare } from "./scripts/check_performance.mjs";
          const plan = [{ name: "Opens", data: "10 files", unit: "ms" }];
          const kept = { name: "Opens", data: "10 files", unit: "ms", revision: "a".repeat(40), date: "2026-01-01", platform: "Linux",
            runner: "2 threads", method: "Open it", samples: [10, 11, 12, 10, 11, 12, 10, 11, 12, 13] };
          const problems = (change) => check_baselines([{ ...kept, ...change }], plan).length;
          console.log(JSON.stringify({
            whole: problems({}), short: problems({ samples: [10] }), broken: problems({ samples: Array(10).fill(null) }), other: problems({ data: "1 file" }),
            unknown: problems({ revision: "main" }), none: check_baselines([], plan).length, extra: check_baselines([kept, { ...kept, name: "Closes" }], plan).length,
            same: compare([10, 12, 13], kept), noisy: compare([12, 30, 40], kept), slow: compare([30, 31, 32], kept) }));"""
        found = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script], text=True))
        self.assertEqual([found[k] for k in ("whole", "short", "broken", "other", "unknown", "none", "extra")], [0, 1, 1, 1, 1, 1, 1])
        self.assertEqual([found[k].split(":")[0] for k in ("same", "noisy", "slow")], ["within what was seen before"] * 2 + ["to review"])
        report = combined(product())
        report["performance"] = dict(problems=[], measured=[dict(name="Opens", result=found["slow"])])
        stop, report, _ = run(report=report)
        self.assertEqual(stop, [])
        self.assertIn(("performance to review", "Opens"), kinds(report["analysis"]))

    def test_a_report_must_hold_exactly_the_listed_checks(self):
        def missing(report):
            report["journeys"]["X-READ-001"]["tests"].clear()

        def twice(report):
            report["journeys"]["X-READ-001"]["tests"] *= 2

        def other_runner(report):
            report["journeys"]["X-READ-001"]["tests"][0]["runner"] = "device"

        def suite_that_never_ran(report):
            report["suites"].remove("node")

        def unknown_capability(report):
            report["journeys"]["X-OTHER-001"] = report["journeys"]["X-READ-001"]
        self.assertEqual(run()[0], [])
        for change in (missing, twice, other_runner, suite_that_never_ran, unknown_capability):
            report = combined(product())
            change(report)
            with self.subTest(change.__name__), self.assertRaises(ValueError):
                run(report=report)
        self.assertEqual(ev.judge(product()[1], [])[0]["result"], "not run")

    def test_a_surface_that_leads_nowhere_stops_a_merge(self):
        group = {"class": "established critical capability", "capability": "X-SAVE-001", "surfaces": ["screen:/", "endpoint:/api/save"]}

        def seen(*names, broken=(), unlisted=()):
            return dict(surfaces=[dict(name=name) for name in names], broken=list(broken), unlisted=list(unlisted), candidates=[], decisions=[])
        both = seen(*group["surfaces"], unlisted=["screen:/new"])
        stop, report, _ = run(surfaces=both, listed=[group])
        self.assertEqual(stop, [])
        self.assertIn(("new surface without a place in the list", "screen:/new"), kinds(report["analysis"]))
        gone = dict(problem="listed surface is gone", name="endpoint:/api/save", capability="X-SAVE-001")
        self.assertEqual(kinds(run(surfaces=seen("screen:/", broken=[gone]), listed=[group])[0]), {("disconnected", "X-SAVE-001")})
        # Taking it off the list as well needs a reason that names the capability.
        self.assertEqual(kinds(run(surfaces=seen("screen:/"), listed=[group])[0]), {("unauthorized change", "X-SAVE-001")})
        self.assertEqual(run(surfaces=seen("screen:/"), listed=[group], reasons=["the owner retired it: X-SAVE-001"])[0], [])

    def test_a_requirement_for_journeys_needs_a_journey(self):
        rows = [dict(matrix()[0], verification=[f"journey:{key}"]) for key in ("X-SAVE-001", "X-READ-001")]
        _, report, _ = run(rows=rows)
        self.assertEqual([r["classification"] for r in report["requirements"]["rows"]], ["IMPLEMENTED_VERIFIED", "PARTIALLY_IMPLEMENTED"])

    def test_a_report_from_an_untrusted_run_is_refused(self):
        for field in (dict(conclusion="failure"), dict(conclusion="cancelled"), dict(status="in_progress", conclusion=None),
                      dict(event="pull_request"), dict(head_branch="feature"), dict(path=".github/workflows/other.yml"),
                      dict(head_repository={"full_name": "fork/product"}), dict(head_repository=None),
                      dict(repository={"full_name": "other/product"})):
            with self.subTest(**field):
                self.assertIsNone(baseline_from(Api(**field))[0])
        self.assertIsNone(baseline_from(Api(), lambda _: False)[0])

    def test_a_damaged_or_foreign_report_is_refused(self):
        good = combined(product(), OLD)
        single = dict(good, suite="node")
        future = dict(good, schema=99)
        partial = copy.deepcopy(good)
        del partial["journeys"]["X-SAVE-001"]["tests"][0]["result"]
        for api in (Api(digest="sha256:0"), Api(combined(product(), NEW)), Api(dict(good, repository="Other")), Api(single), Api(future),
                    Api(partial), Api(names=("other.json",)), Api(names=(ev.REPORT, "../extra")), Api(dict(good, journeys={}))):
            report, source = baseline_from(api)
            self.assertIsNone(report)
            self.assertEqual(len(source["refused"]), 1)

    def test_without_a_report_the_first_run_starts_safely(self):
        report, source = baseline_from(Api(expired=True))
        self.assertEqual((report, source["sha"], source["refused"]), (None, None, ["7: report expired or missing"]))
        # The contract is still compared, and a failed check still stops the merge.
        self.assertTrue(run(product()[1:], baseline=False, rows=[dict(matrix()[0], capabilities=[], verification=["capability:X-READ-001"])])[0])
        stop, _, summary = run(report=combined(product(), reports_it="failed"), baseline=False)
        self.assertEqual(kinds(stop), {("failed check", "X-SAVE-001")})
        self.assertIn("No trusted earlier report", summary)

    def test_a_github_failure_is_not_a_missing_report(self):
        class Down(Api):
            def json(self, path):
                raise urllib.error.HTTPError(path, 503, "down", {}, None)
        with self.assertRaises(urllib.error.HTTPError):
            baseline_from(Down())

    # Requirements and gaps

    def test_the_requirement_list_is_complete_and_holds_no_results(self):
        caps, gaps, rows = (json.loads(Path(p).read_text()) for p in (ev.INVENTORY, ev.REGISTER, ev.MATRIX))
        import check_breaks_test
        import check_surfaces_test
        known = {name for cases in (Controls, check_surfaces_test.Controls, check_breaks_test.Controls) for name in dir(cases) if name.startswith("test_")}
        ev.validate_matrix(rows, caps, gaps, known)
        row = next(r for r in rows if r["verification"] and not r.get("not_applicable"))
        for change in (dict(classification="IMPLEMENTED_VERIFIED"), dict(verification=["control:test_none"]), dict(capabilities=["X-NO-001"]),
                       dict(implementation=["no/such/file"]), dict(verification=[], remaining=""), dict(blockers=["EVIDENCE-NONE"]),
                       dict(not_applicable="no"), dict(done_when=" "), dict(id="bad")):
            changed = [dict(r, **change) if r is row else r for r in rows]
            with self.subTest(**change), self.assertRaises(ValueError):
                ev.validate_matrix(changed, caps, gaps, known)
        with self.assertRaises(ValueError):
            ev.validate_matrix([r for r in rows if r["section"] != 16], caps, gaps, known)

    def test_a_requirement_follows_its_evidence(self):
        row = matrix()[0]
        for result, extra, expected in ((True, {}, "IMPLEMENTED_VERIFIED"), (None, {}, "IMPLEMENTED_RUNTIME_UNVERIFIED"),
                                        (False, {}, "PARTIALLY_IMPLEMENTED"), (True, dict(remaining="more"), "PARTIALLY_IMPLEMENTED"),
                                        (True, dict(remaining="all", verification=[]), "MISSING"), (True, dict(blockers=["G"]), "BLOCKED_EXTERNAL"),
                                        (False, dict(blockers=["G"]), "PARTIALLY_IMPLEMENTED"), (True, dict(not_applicable="x"), "NOT_APPLICABLE")):
            with self.subTest(expected=expected, **extra):
                self.assertEqual(ev.classify(dict(row, **extra), lambda _, r=result: r), expected)

    def test_a_job_that_did_not_succeed_proves_nothing(self):
        rows = [dict(matrix()[0], verification=["job:security"])]
        for result, name in (("success", "IMPLEMENTED_VERIFIED"), ("failure", "PARTIALLY_IMPLEMENTED"), ("cancelled", "IMPLEMENTED_RUNTIME_UNVERIFIED"),
                             ("skipped", "IMPLEMENTED_RUNTIME_UNVERIFIED")):
            _, report, _ = run(rows=rows, jobs={"security": {"result": result}})
            self.assertEqual(report["requirements"]["rows"][0]["classification"], name)

    def test_gaps_are_listed_once_and_blockers_are_not_defects(self):
        def gap(key, **fields):
            return dict(dict(id=key, capability="X-READ-001", status="open", classification="verification blocker", severity=None,
                             journey="Read", platforms=["Android"]), **fields)
        gaps = [gap("G1"), gap("G2", status="returned", classification="confirmed defect", severity="P1"), gap("G3", status="resolved")]
        _, report, _ = run(gaps=gaps, report=combined(product(), reports_it="failed"))
        found = [(g["kind"], g["id"]) for g in report["analysis"]]
        self.assertEqual(len(found), len(set(found)))
        self.assertLessEqual({("verification blocker", "G1"), ("confirmed P1 defect", "G2"), ("returned", "G2"),
                              ("criterion failed", "X-SAVE-001-A2")}, set(found))
        self.assertNotIn("G3", {key for _, key in found})

    def test_the_merge_gate_needs_the_report(self):
        text = next(t for t in (p.read_text() for p in Path(".github/workflows").glob("*.yml")) if "\n  functional-report:\n" in t)
        gate = text.split("\n  required:\n")[1]
        self.assertRegex(gate, r"needs:\s*\[[^\]]*\bfunctional-report\b")
        self.assertIn("if: always()", gate)
        report = re.split(r"\n  \w[\w-]*:\n", text.split("\n  functional-report:\n")[1])[0]
        self.assertIn("scripts/check_evidence.py", report)
        self.assertNotIn("continue-on-error", report)

    def test_every_piece_of_evidence_is_protected(self):
        paths = [ev.INVENTORY, ev.REGISTER, ev.MATRIX, "docs/PRODUCT_SURFACES.json", "docs/PERFORMANCE_BASELINES.json", "docs/FUNCTIONAL_ASSURANCE.md",
                 "AGENTS.md", "scripts/check-functional.py", "scripts/check_evidence.py", ".github/workflows/assurance.yml"]
        script = f"""import {{ find_weakened }} from "./scripts/check-safeguards.mjs";
            const change = path => ({{ path, old_path: path, status: "M", before: "a", after: "b", added: ["b"], removed: ["a"] }});
            console.log(JSON.stringify({json.dumps(paths)}.filter(path => find_weakened([change(path)]).length === 0)));"""
        found = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(found.stdout), [])

    def test_the_agent_instructions_name_the_evidence(self):
        text = Path("AGENTS.md").read_text()
        for name in (ev.INVENTORY, ev.REGISTER, "docs/FUNCTIONAL_ASSURANCE.md", "Safeguard-Change:", "criteria"):
            self.assertIn(name, text)
        self.assertIn("AGENTS.md", Path("CLAUDE.md").read_text())


def finish(cases):
    """Run the controls of one file. "--save" adds their results to a list that the report reads."""
    result = unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.loadTestsFromTestCase(cases))
    if "--save" in sys.argv:
        save = Path(sys.argv[sys.argv.index("--save") + 1])
        known = json.loads(save.read_text()) if save.exists() else {}
        broken = [test.id() for test, _ in [*result.failures, *result.errors]]
        # A failure while preparing belongs to no single control, so none of them counts.
        whole = any("setUpClass" in name for name in broken)
        for name in filter(lambda n: n.startswith("test_"), dir(cases)):
            known[name] = "failed" if whole or any(name in b for b in broken) else "passed"
        save.write_text(json.dumps(known, indent=1))
    sys.exit(not result.wasSuccessful())


if __name__ == "__main__":
    finish(Controls)
