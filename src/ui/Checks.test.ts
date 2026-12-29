import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { CiReport } from '../bridge/types';
import { CheckResults, checked_ago, ci_headline } from './Checks';

const scope = { repoId: 'r', head: 'a'.repeat(40), branch: 'main' };
const job = {
  id: 2, name: 'Test', status: 'completed', conclusion: 'failure', suite: 4, provider: 'github-actions',
  started: '', finished: '', reason: '', actions: true, url: 'https://github.com/o/r/actions/runs/1/job/2',
};
const failure = {
  ...job, tail: [], logUnavailable: 'Log expired', step: 'Run tests', located: 1, unplaced: 0,
  location: { path: 'a.ts', line: 9, column: 1, message: 'Bad type', code: null, severity: 'error' as const },
};
const report: CiReport = {
  repo: 'o/r', branch: scope.branch, localSha: scope.head, sha: scope.head,
  pull: null, pulls: [], changedSince: false, incomplete: false, canPoll: false,
  total: 2, passed: 1, pending: 0, other: 0, skipped: 0, workflows: [],
  entries: [{ ...job, id: 1, name: 'Build', conclusion: 'success' }, job], jobs: [failure], diagnostics: [],
};
const render = (data: CiReport) => renderToStaticMarkup(createElement(CheckResults, { scope, report: data }));

it('selects a failed job and offers the mapped source line only for the checkout', () => {
  const html = render(report);
  expect(html).toContain('Run tests');
  expect(html).toContain('a.ts:9');
  expect(html).toContain('Open source');
  expect(html.indexOf('Run tests')).toBeLessThan(html.indexOf('Job log'));
  expect(render({ ...report, sha: 'b'.repeat(40) })).not.toContain('Open source');
});

it('explains an unmapped error and expired log while retaining the job link', () => {
  const html = render({ ...report, jobs: [{ ...failure, location: null, located: 0 }] });
  expect(html).toContain('No verified location');
  expect(html).not.toContain('Open source');
  expect(html).toContain('Log expired');
  expect(html).toContain('View job on GitHub');
});

it('leads with the workflow name, a job per row and its state in words', () => {
  const html = render({ ...report, entries: report.entries.map((e) => ({ ...e, suite: 9 })), workflows: [
    { id: 1, name: 'Assurance', check_suite_id: 9, head_sha: scope.head, run_number: 432, status: 'completed', conclusion: 'failure' },
  ] });
  expect(html).toMatch(/wf-group__name">Assurance<\/span><\/summary>/);
  expect(html).toMatch(/Build<\/span><\/span><span class="wf-job__state">Passed/);
  expect(html).toMatch(/aria-pressed="true"[^]*?Test<\/span><\/span><span class="wf-job__state">Failed/);
  expect(html.indexOf('First failure')).toBeLessThan(html.indexOf('Bad type'));
});

it('says in the title bar what most needs attention, and never calls partial results passed', () => {
  const [passed, failed] = report.entries;
  const waiting = { ...job, id: 3, status: 'queued', conclusion: '' };
  const skipped = { ...job, id: 4, conclusion: 'skipped' };
  expect(ci_headline({ ...report, entries: [passed!, waiting, failed!] })).toEqual(['Failed', '1 failed']);
  expect(ci_headline({ ...report, entries: [passed!, waiting] })).toEqual(['Queued', '1 queued']);
  expect(ci_headline({ ...report, entries: [passed!, skipped] })).toEqual(['Passed', 'Passed']);
  expect(ci_headline({ ...report, entries: [passed!], incomplete: true })).toEqual(['Unknown', 'Incomplete']);
  expect(ci_headline({ ...report, entries: [] })).toEqual(['Unknown', 'No checks']);
});

it('stops saying “just now” once a minute has gone by', () => {
  expect(checked_ago(0, 59_000)).toBe('just now');
  expect(checked_ago(0, 60_000)).toBe('1 min ago');
  expect(checked_ago(0, 3_600_000)).toMatch(/^at /);
});

it('puts a workflow with a failure first and opens its failed job', () => {
  const [passed, failed] = report.entries;
  const html = render({ ...report, entries: [{ ...passed!, suite: 1, provider: 'fine' }, { ...failed!, suite: 2, provider: 'broken' }] });
  expect(html.indexOf('broken')).toBeLessThan(html.indexOf('fine'));
  expect(html).toContain('First failure');
});

it('opens on the failure that names a line, before one that only sums up the others', () => {
  const summary = { ...failure, id: 9, name: 'Required', location: null, located: 0 };
  const html = render({ ...report, entries: [{ ...job, id: 9, name: 'Required' }, ...report.entries], jobs: [summary, failure] });
  expect(html).toContain('a.ts:9');
});
