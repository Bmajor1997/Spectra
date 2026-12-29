import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { CiReport } from '../bridge/types';
import { CheckResults } from './Checks';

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
  pull: null, changedSince: false, incomplete: false, canPoll: false,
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
