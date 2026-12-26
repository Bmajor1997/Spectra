import pathlib
import re
import unittest
import subprocess
import json
import textwrap

ROOT = pathlib.Path(__file__).resolve().parents[1]

class PolicyTests(unittest.TestCase):
    def test_required_gate(self):
        workflow = (ROOT / ".github/workflows/assurance.yml").read_text()
        for job in ("BASELINE", "FRONTEND", "NATIVE", "DESKTOP", "SECURITY", "SANDBOX", "COVERAGE"):
            self.assertIn(f'test "${job}" = success', workflow)
        self.assertIn("if: always()", workflow)

    def test_review_identity_and_revision(self):
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        for requirement in ("state?.commit_sha === head", "claude_approved === true",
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
const owner = {id: 531, type: 'User'};
const summary = (state, user = codex) => ({
  user, updated_at: '2026-12-18T00:00:00Z',
  body: '<!-- codex-pull-request-review-summary -->\\n<!-- codex-review-state:v1 ' +
    JSON.stringify({code_review: {commit_sha: head, status: 'completed', has_any_findings: false, ...state}}) + ' -->',
});
const limit = 'You have reached your Codex usage limits for code reviews. You can see your limits in the dashboard.';
const unavailable = {user: codex, body: limit};
const cases = [
  ['clean exact head', [summary({})], [], [], true],
  ['stale summary', [summary({commit_sha: 'b'.repeat(40)})], [], [], false],
  ['non-bot summary', [summary({}, {id: BOT_ID, type: 'User'})], [], [], false],
  ['findings remain', [summary({has_unresolved_findings: true})], [], [], false],
  ['unresolved thread', [summary({})], [], [{isResolved: false}], false],
  ['changes requested', [summary({})], [{user: codex, commit_id: head, state: 'CHANGES_REQUESTED'}], [], false],
  ['Claude approval during a Codex outage', [unavailable, summary({status: 'failed'})], [], [], true, true],
  ['Claude approval without an outage', [], [], [], false, true],
  ['Claude approval with an outage only the owner reports', [{...unavailable, user: owner}], [], [], false, true],
  ['an outage without Claude approval', [unavailable], [], [], false, false],
  ['Claude approval with an unresolved thread', [unavailable], [], [{isResolved: false}], false, true],
  ['Codex findings on this head outrank Claude', [unavailable, summary({has_unresolved_findings: true})], [], [], false, true],
];
for (const [label, comments, reviews, threads, expected, claude_approved] of cases) {
  assert.equal(evaluate_review({head, comments, reviews, threads, claude_approved}).ready, expected, label);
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

def workflow_function(name, signature):
    """One function from a workflow's inline script, so the test runs the code that ships."""
    lines = (ROOT / ".github/workflows" / name).read_text().splitlines()
    start = next(i for i, line in enumerate(lines) if line.strip().startswith(signature))
    indent = lines[start][: len(lines[start]) - len(lines[start].lstrip())]
    end = next(i for i in range(start, len(lines)) if lines[i] == indent + "}")
    return textwrap.dedent("\n".join(lines[start : end + 1]))


class FallbackReviewTests(unittest.TestCase):
    """The Claude fallback (docs/REVIEW_FALLBACK.md)."""

    def run_node(self, script):
        subprocess.run(["node", "-e", "const assert = require('node:assert/strict');\n" + script], check=True)

    def test_approval_needs_a_run_of_the_trusted_workflow(self):
        self.run_node(workflow_function("review-readiness.yml", "async function find_claude_approval(") + """
const head = 'a'.repeat(40);
const receipt = (run, extra) => ({user: {login: 'github-actions[bot]', type: 'Bot'}, commit_id: head, submitted_at: '2026-12-24T00:00:00Z',
  body: `<!-- claude-fallback-review:v1 run=${run} head=${head} -->\\n`, ...extra});
const good = {path: '.github/workflows/claude-review.yml', head_branch: 'main', head_repository: {full_name: 'o/r'}, event: 'workflow_run', status: 'completed', conclusion: 'success'};
const job = {name: 'Claude approval ' + head, conclusion: 'success'};
const cases = [
  ['a trusted run that approved this commit', [receipt(1)], good, [job], true],
  ['no receipt', [], good, [job], false],
  ['a receipt written by a person', [receipt(1, {user: {login: 'someone', type: 'User'}})], good, [job], false],
  ['a receipt for another commit', [receipt(1, {commit_id: 'b'.repeat(40)})], good, [job], false],
  ['a run of another workflow', [receipt(1)], {...good, path: '.github/workflows/evil.yml'}, [job], false],
  ['a run on a pull request branch', [receipt(1)], {...good, head_branch: 'claude/x'}, [job], false],
  ['a fork branch called main', [receipt(1)], {...good, head_repository: {full_name: 'evil/r'}}, [job], false],
  ['a pull_request run', [receipt(1)], {...good, event: 'pull_request'}, [job], false],
  ['a run that failed', [receipt(1)], {...good, conclusion: 'failure'}, [job], false],
  ['a run that found problems', [receipt(1)], good, [{...job, conclusion: 'skipped'}], false],
  ['an approval of another commit', [receipt(1)], good, [{...job, name: 'Claude approval ' + 'b'.repeat(40)}], false],
];
(async () => {
  for (const [label, reviews, run, jobs, expected] of cases)
    assert.equal(await find_claude_approval({head, reviews, repository: 'o/r', default_branch: 'main', get_run: async () => run, list_jobs: async () => jobs}), expected, label);
  // A later review of the same commit replaces an earlier approval.
  const reviews = [receipt(1), receipt(2, {submitted_at: '2026-12-24T01:00:00Z'})];
  assert.equal(await find_claude_approval({head, reviews, repository: 'o/r', default_branch: 'main', get_run: async () => good, list_jobs: async id => id === 1 ? [job] : []}), false);
})().catch(e => { console.error(e); process.exitCode = 1; });
""")

    def test_a_codex_approval_from_before_a_base_change(self):
        self.run_node("const BOT_ID = 199175422;\n" + workflow_function("review-readiness.yml", "function current_evidence(") + """
const user = {id: BOT_ID, type: 'Bot'};
const report = state => ({user, updated_at: '2026-11-22T12:00:00Z', body: '<!-- codex-pull-request-review-summary --><!-- codex-review-state:v1 ' + JSON.stringify({code_review: state}) + ' -->'});
const summary = report({has_any_findings: false});
const notice = {user, updated_at: '2026-11-22T12:00:00Z', body: 'You have reached your Codex usage limits for code reviews.'};
const approval = {user, state: 'APPROVED', submitted_at: '2026-11-22T12:00:00Z'}, objection = {...approval, state: 'CHANGES_REQUESTED'};
const kept = (created_at, event = 'base_ref_changed') => {
  const {comments, reviews} = current_evidence({comments: [summary, notice], reviews: [approval, objection], events: [{event, created_at}]});
  return comments.length + reviews.length;
};
assert.equal(kept('2026-11-22T13:00:00Z', 'renamed'), 4);
for (const state of [{has_any_findings: true}, {has_any_findings: false, has_unresolved_findings: true}])
  assert.equal(current_evidence({comments: [report(state)], reviews: [], events: [{event: 'base_ref_changed', created_at: '2026-11-22T13:00:00Z'}]}).comments.length, 1, 'findings stay');
assert.equal(kept('2026-11-22T11:00:00Z'), 4, 'reviewed after the change');
for (const date of ['2026-11-22T13:00:00Z', 'unreadable']) assert.equal(kept(date), 2, date);
assert.equal(kept('2026-11-22T13:00:00Z', 'automatic_base_change_succeeded'), 2);
""")
        workflow = (ROOT / ".github/workflows/review-readiness.yml").read_text()
        self.assertIn("evaluate_review({ head, ...current_evidence({ comments, reviews, events })", workflow)
        self.assertIn("pr.draft || elsewhere", workflow)

    def test_when_a_fallback_is_due(self):
        self.run_node("const BOT_ID = 199175422;\n" + workflow_function("claude-review.yml", "function fallback_due(") + """
const sha = 'a'.repeat(40), now = Date.parse('2026-12-24T12:00:00Z');
const codex = {id: BOT_ID, type: 'Bot'};
const limit = {user: codex, created_at: '2026-12-24T11:00:00Z', body: 'You have reached your Codex usage limits for code reviews. See the dashboard.'};
const state = status => ({user: codex, created_at: '2026-12-24T11:30:00Z', body: '<!-- codex-review-state:v1 ' + JSON.stringify({code_review: {commit_sha: sha, status}}) + ' -->'});
const base = {pr: {state: 'open', draft: false, base: {ref: 'main', repo: {default_branch: 'main'}}, head: {sha, repo: {full_name: 'o/r'}}}, repository: 'o/r', comments: [limit], reviews: [], assured: true, manual: false, now};
const due = extra => fallback_due({...base, ...extra}) === null;
const reviewed = [{user: {login: 'github-actions[bot]'}, commit_id: sha, body: '<!-- claude-fallback-review:v1 run=1 -->'}];
assert.equal(due({}), true, 'Codex is out of usage');
assert.equal(due({comments: [limit, state('failed')]}), true, 'a failed Codex review is not a review');
assert.equal(due({comments: [limit, state('completed')]}), false, 'Codex reviewed it');
assert.equal(due({comments: []}), false, 'no outage');
assert.equal(due({comments: [{...limit, user: {id: 1, type: 'User'}}]}), false, 'an outage a person claims');
assert.equal(due({now: now + 86400000}), false, 'an old notice');
assert.equal(due({now: now + 86400000, manual: true}), true, 'an old notice, asked for by hand');
assert.equal(due({assured: false}), false, 'checks have not passed');
assert.equal(due({reviews: reviewed}), false, 'once per commit');
assert.equal(due({pr: {...base.pr, draft: true}}), false, 'draft');
assert.equal(due({pr: {...base.pr, head: {sha, repo: {full_name: 'evil/r'}}}}), false, 'fork');
assert.equal(due({pr: {...base.pr, head: {sha, repo: null}}, manual: true}), false, 'deleted fork');
assert.equal(due({pr: {...base.pr, base: {ref: 'feature', repo: {default_branch: 'main'}}}, manual: true}), false, 'reviewed against another branch');
""")

    def test_what_a_review_posts(self):
        self.run_node(workflow_function("claude-review.yml", "function build_review(") + """
const head = 'a'.repeat(40);
const finding = (severity, extra) => ({severity, path: 'pr/src/a.ts', line: 3, title: 'Bug', detail: 'Detail', ...extra});
const build = findings => build_review({result: {summary: 'Read it all.', findings}, head, run_id: 7});
assert.ok(build([]).body.startsWith(`<!-- claude-fallback-review:v1 run=7 head=${head} -->`));
assert.equal(build([]).approved, true);
assert.equal(build([finding('P3')]).approved, true);
assert.equal(build([finding('P3')]).comments.length, 0);
for (const severity of ['P0', 'P1', 'P2']) assert.equal(build([finding(severity)]).approved, false, severity);
assert.deepEqual(build([finding('P1')]).comments[0], {path: 'src/a.ts', line: 3, side: 'RIGHT', body: '**P1: Bug**\\n\\nDetail'});
assert.ok(build([finding('P1')]).fallback_body.includes('src/a.ts:3'));
const hostile = build([finding('P1', {detail: '<!-- codex --> @codex review'})]).comments[0].body;
assert.ok(!hostile.includes('<!--') && !hostile.includes('@codex'));
assert.throws(() => build([finding('none')]));
assert.throws(() => build_review({result: {summary: 'x'}, head, run_id: 7}));
""")

    def test_the_reviewer_cannot_act(self):
        workflow = (ROOT / ".github/workflows/claude-review.yml").read_text()
        review = workflow[workflow.index("\n  review:\n") : workflow.index("\n  publish:\n")]
        self.assertNotIn(": write", review)
        self.assertNotIn("needs.select.outputs.head }}\n          fetch-depth", review)
        # A .gitattributes in the pull request must not hide a file from the reviewer.
        self.assertEqual(workflow.count("--attr-source="), 2)
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN", workflow.replace(review, "").split("\non:\n")[1])
        script = (ROOT / ".github/reviewer/review.sh").read_text()
        for flag in ("--restricted", "--safe-mode", "--strict-mcp-config", "--permission-mode dontAsk", "--tools 'Read,Grep,Glob'"):
            self.assertIn(flag, script)


class ReleaseTests(unittest.TestCase):
    def test_release_needs_main_the_checks_and_a_guarded_key(self):
        text = (ROOT / ".github/workflows/release.yml").read_text()
        jobs = dict(re.findall(r"\n  (\w+):\n(.*?)(?=\n  (?:#|\w+:\n)|\Z)", text.split("\njobs:")[1], re.S))
        self.assertIn('check_name: "Required assurance"', jobs["verify"])
        self.assertIn("context.ref !== `refs/heads/${main}`", jobs["verify"])
        self.assertIn("needs: verify", jobs["build"])
        self.assertNotIn("secrets.", jobs["build"])
        self.assertIn("environment: release", jobs["sign"])


if __name__ == "__main__":
    unittest.main()
