"""Negative controls for evidence collection. No application or provider access."""
import copy
import json
from pathlib import Path
import runpy
import unittest

audit = runpy.run_path("scripts/check-functional.py")


class FunctionalEvidence(unittest.TestCase):
    def test_invalid_contracts(self):
        caps = json.loads(Path(audit["INVENTORY"]).read_text())
        gaps = json.loads(Path(audit["REGISTER"]).read_text())
        audit["validate"](caps, gaps)
        for field, value in (("id", caps[1]["id"]), ("acceptance", []),
                             ("status", "verified"), ("verification", []),
                             ("platforms", ["unknown"]), ("criticality", "P9")):
            changed = copy.deepcopy(caps)
            changed[0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                audit["validate"](changed, gaps)

    def test_incomplete_results(self):
        for runner, line in (("node","✔ saves (12.4ms)"), ("cargo","test store::saves ... ok")):
            test = {"runner":runner, "case":"saves"}
            self.assertEqual(audit["outcome"](test,line,runner,{}),"passed")
            for output in ("",line+"\n"+line,"test saves ... ignored","﹣ saves (2ms)"):
                self.assertNotEqual(audit["outcome"](test,output,runner,{}),"passed")

    def test_desktop_results_must_name_one_passed_journey(self):
        test = {"path":audit["DESKTOP"], "case":"opens", "runner":"desktop"}
        def result(*items):
            log = json.dumps([{"name":name, "ok":ok} for name, ok in items])
            return audit["outcome"](test, log, "desktop", audit["desktop_results"](log))
        self.assertEqual(result(("opens",True)), "passed")
        for items in ((), (("opens",False),), (("opens",True),("opens",True)), (("other",True),)):
            self.assertNotEqual(result(*items), "passed")
        self.assertEqual(audit["outcome"](test, "", "cargo", []), "separate suite, result uncollected")

    def test_skips_do_not_disappear(self):
        test = {"case":"saves","runner":"node"}
        for skipped in ("﹣ saves (1ms) # SKIP", "✔ saves (1ms) # TODO"):
            for log in (skipped, skipped + "\n✔ saves (2ms)"):
                self.assertNotEqual(audit["outcome"](test,log,"node",[]),"passed")

    def test_expected_failure_is_not_success(self):
        for runs in ([], [{"status":"failed"}], [{"status":"skipped"}]):
            data = {"specs":[{"file":"editor.spec.js", "title":"saves", "tests":[
                {"status":"expected", "expectedStatus":"failed", "results":runs}]}]}
            self.assertNotEqual(audit["ui_results"](json.dumps(data))[0][2],"passed")

    def test_duplicate_title(self):
        data = {"testResults":[{"name":"tests/editor.ts", "assertionResults":[
            {"title":"saves", "status":"pending"}, {"title":"saves", "status":"passed"}]}]}
        test = {"path":"tests/editor.ts", "case":"saves", "runner":"separate"}
        results = audit["ui_results"](json.dumps(data))
        self.assertEqual(audit["outcome"](test,"","ui",results),"missing or ambiguous")

    def test_wrong_screen(self):
        test = {"path":"tests/editor.ts", "case":"saves", "runner":"separate"}
        result = audit["outcome"](test,"","ui",[("tests/list.ts","saves","passed")])
        self.assertNotEqual(result,"passed")


if __name__ == "__main__":
    unittest.main()
