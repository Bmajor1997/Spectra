import pathlib
import unittest
import subprocess
import json
import textwrap

ROOT = pathlib.Path(__file__).resolve().parents[1]

class PolicyTests(unittest.TestCase):
    def test_required_gate(self):
        workflow = (ROOT / ".github/workflows/assurance.yml").read_text()
        for job in ("BASELINE", "FRONTEND", "NATIVE"):
            self.assertIn(f'test "${job}" = success', workflow)
        self.assertIn("if: always()", workflow)

    def test_review_identity_and_revision(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        for requirement in ("state?.commit_sha === head", "claudeId > 0",
                            "item.commit_id === head", "unresolved.length === 0",
                            "unavailable && !current", 'publish_status("failure"'):
            self.assertIn(requirement, workflow)
        self.assertNotIn("actions/checkout@", workflow)

    def test_reconciliation_queue(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        self.assertNotIn("matrix:", workflow)
        self.assertNotIn("PR_NUMBER:", workflow)
        self.assertIn('const pulls = await github.paginate(github.rest.pulls.list, { owner, repo, state: "open", per_page: 100 });', workflow)
        self.assertIn("for (const pr of pulls)", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        self.assertIn("if (verification_error) throw verification_error", workflow)

    def test_shared_head_gate(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        self.assertIn("group: review-readiness-repository", workflow)
        start = workflow.index("                const openPulls =")
        end = workflow.index("                const summary = [", start)
        guard = textwrap.dedent(workflow[start:end])
        cases = [
            ([{"head": {"sha": "a"}, "number": 1}], 1, True, True),
            ([{"head": {"sha": "a"}, "number": 1}], 1, False, False),
            ([{"head": {"sha": "a"}, "number": 1}, {"head": {"sha": "a"}, "number": 2}], 1, True, False),
            ([{"head": {"sha": "a"}, "number": 2}, {"head": {"sha": "a"}, "number": 1}], 2, True, False),
            ([], 1, True, False),
            ([{"head": {"sha": "a"}, "number": 2}], 1, True, False),
        ]
        script = """
async function run(open, number, ready) {
  const github = {paginate: async () => open, rest: {pulls: {list: null}}};
  const owner = "owner", repo = "repo", head = "a", pr = {number};
  const result = {ready, reasons: []};
""" + guard + """
  return result.ready;
}
(async () => {
  for (const [open, number, ready, expected] of CASES) {
    if (await run(open, number, ready) !== expected) throw Error("Shared head regression");
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
"""
        subprocess.run(["node", "-e", "const CASES = " + json.dumps(cases) + ";\n" + script], check=True)

if __name__ == "__main__":
    unittest.main()
