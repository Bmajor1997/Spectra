import { describe, expect, it } from 'vitest';
import { line_diff } from './ExternalSessions';
import { observed_path } from '../state/observed';
import type { ObservedEvent } from '../bridge';

describe('line_diff', () => {
  it('marks added and removed lines and keeps the rest', () => {
    const d = line_diff('{\n  "a": 1\n}\n', '{\n  "a": 1,\n  "hooks": {}\n}\n');
    expect(d).toEqual([
      { sign: ' ', text: '{' },
      { sign: '-', text: '  "a": 1' },
      { sign: '+', text: '  "a": 1,' },
      { sign: '+', text: '  "hooks": {}' },
      { sign: ' ', text: '}' },
    ]);
  });
  it('shows a new file as all additions', () => {
    expect(line_diff('', '{}\n')).toEqual([{ sign: '+', text: '{}' }]);
  });
});

describe('observed events', () => {
  const e = (over: Partial<ObservedEvent>): ObservedEvent => ({
    agent: 'codex',
    sessionId: 's',
    repoId: 'r1',
    kind: 'fileTouched',
    relPath: 'src/a.ts',
    op: 'edit',
    at: 0,
    ...over,
  });
  it('light only files in the repository on screen', () => {
    expect(observed_path(e({}), 'r1')).toBe('src/a.ts');
    expect(observed_path(e({}), 'r2')).toBeNull();
    expect(observed_path(e({ repoId: null }), 'r1')).toBeNull();
    expect(observed_path(e({ kind: 'toolStarted' }), 'r1')).toBeNull();
    expect(observed_path(e({ relPath: null }), 'r1')).toBeNull();
  });
});
