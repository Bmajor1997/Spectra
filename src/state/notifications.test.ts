import { describe, expect, it } from 'vitest';
import type { CheckEnded, RunEnded } from '../bridge';
import { MAX_NOTICES, fromCheck, fromRun, useNotifications } from './notifications';

const run = (over: Partial<RunEnded> = {}): RunEnded => ({
  runId: 1,
  repoId: 'r1',
  agent: 'codex',
  slot: 1,
  ok: true,
  detail: null,
  ...over,
});
const check = (over: Partial<CheckEnded> = {}): CheckEnded => ({
  runId: 1,
  repoId: 'r1',
  command: 'npm test',
  exitCode: 0,
  timedOut: false,
  durationMs: 1234,
  diagnostics: [],
  output: '',
  outputTruncated: false,
  ...over,
});
const diag = (severity: 'error' | 'warning') => ({ path: 'a.ts', line: 1, column: 1, severity, message: 'm', code: null });

describe('notifications', () => {
  it('describes how an agent run ended', () => {
    expect(fromRun(run())).toMatchObject({ tone: 'ok', title: 'Codex CX-01 finished' });
    expect(fromRun(run({ ok: false, detail: 'exit 1' }))).toMatchObject({ tone: 'error', title: 'Codex CX-01 failed', detail: 'exit 1' });
    expect(fromRun(run({ stopped: true, ok: false }))).toMatchObject({ tone: 'info', title: 'Codex CX-01 was stopped' });
    expect(fromRun(run({ slot: undefined }))).toBeNull();
  });

  it('describes check results from the real exit and diagnostics', () => {
    expect(fromCheck(check())).toMatchObject({ tone: 'ok', title: 'Check passed: npm test', detail: 'exit 0 · 1.2 s' });
    expect(fromCheck(check({ diagnostics: [diag('warning')] }))).toMatchObject({ tone: 'warning' });
    expect(fromCheck(check({ exitCode: 1, diagnostics: [diag('error'), diag('error')] }))).toMatchObject({
      tone: 'error',
      detail: '2 errors · exit 1 · 1.2 s',
    });
    expect(fromCheck(check({ exitCode: null, timedOut: true }))).toMatchObject({ tone: 'error', title: 'Check timed out: npm test' });
    expect(fromCheck(check({ exitCode: null }))).toMatchObject({ tone: 'info', title: 'Check stopped: npm test' });
  });

  it('counts unread until the panel opens and keeps a bounded list', () => {
    const s = useNotifications.getState();
    s.clear();
    s.push(fromRun(run()));
    s.push(fromRun(run()));
    expect(useNotifications.getState().unread).toBe(2);
    s.setOpen(true);
    expect(useNotifications.getState().unread).toBe(0);
    s.push(fromRun(run()));
    expect(useNotifications.getState().unread).toBe(0);
    s.setOpen(false);
    for (let i = 0; i < MAX_NOTICES + 5; i++) s.push(fromRun(run()));
    expect(useNotifications.getState().items).toHaveLength(MAX_NOTICES);
  });
});
