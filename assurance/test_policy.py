import pathlib
import unittest
import subprocess
import json
import textwrap

ROOT = pathlib.Path(__file__).resolve().parents[1]

class PolicyTests(unittest.TestCase):
    def test_required_gate(self):
        workflow = (ROOT / ".github/workflows/assurance.yml").read_text()
        for job in ("BASELINE", "FRONTEND", "NATIVE", "DESKTOP", "SECURITY", "SANDBOX"):
            self.assertIn(f'test "${job}" = success', workflow)
        self.assertIn("if: always()", workflow)

    def test_review_identity_and_revision(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        for requirement in ("state?.commit_sha === head", "claudeId > 0",
                            "item.commit_id === head", "unresolved.length === 0",
                            "unavailable && !current", 'publish_status("failure"'):
            self.assertIn(requirement, workflow)
        self.assertNotIn("actions/checkout@", workflow)

    def test_review_decisions(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        start = workflow.index("            function evaluate_review(")
        end = workflow.index("            // This code runs inline", start)
        evaluator = textwrap.dedent(workflow[start:end])
        script = """
const assert = require('node:assert/strict');
const BOT_ID = 199175422;
""" + evaluator + """
const head = 'a'.repeat(40);
const codex = {id: BOT_ID, type: 'Bot'};
const claude = {id: 531, type: 'Bot'};
process.env.CLAUDE_REVIEW_BOT_ID = String(claude.id);
const summary = (state, user = codex) => ({
  user, updated_at: '2026-12-18T00:00:00Z',
  body: '<!-- codex-pull-request-review-summary -->\\n<!-- codex-review-state:v1 ' +
    JSON.stringify({code_review: {commit_sha: head, status: 'completed', has_any_findings: false, ...state}}) + ' -->',
});
const approval = {user: claude, commit_id: head, state: 'APPROVED'};
const unavailable = {user: codex, body: '<!-- codex-review-unavailable:' + head + ' -->'};
const cases = [
  ['clean exact head', [summary({})], [], [], true],
  ['stale summary', [summary({commit_sha: 'b'.repeat(40)})], [], [], false],
  ['non-bot summary', [summary({}, {id: BOT_ID, type: 'User'})], [], [], false],
  ['findings remain', [summary({has_unresolved_findings: true})], [], [], false],
  ['unresolved thread', [summary({})], [], [{isResolved: false}], false],
  ['changes requested', [summary({})], [{...approval, user: codex, state: 'CHANGES_REQUESTED'}], [], false],
  ['Claude exact head with authenticated outage', [unavailable], [approval], [], true],
  ['Claude without outage evidence', [], [approval], [], false],
  ['Claude with spoofed outage evidence', [{...unavailable, user: claude}], [approval], [], false],
  ['stale Claude approval', [unavailable], [{...approval, commit_id: 'b'.repeat(40)}], [], false],
];
for (const [label, comments, reviews, threads, expected] of cases) {
  assert.equal(evaluate_review({head, comments, reviews, threads}).ready, expected, label);
}
"""
        subprocess.run(["node", "-e", script], check=True)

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
