import { describe, expect, it } from 'vitest';
import { lineDiff } from './ExternalSessions';
import { litPath } from '../state/observed';
import type { ObservedEvent } from '../bridge';

describe('lineDiff', () => {
  it('marks added and removed lines and keeps the rest', () => {
    const d = lineDiff('{\n  "a": 1\n}\n', '{\n  "a": 1,\n  "hooks": {}\n}\n');
    expect(d).toEqual([
      { sign: ' ', text: '{' },
      { sign: '-', text: '  "a": 1' },
      { sign: '+', text: '  "a": 1,' },
      { sign: '+', text: '  "hooks": {}' },
      { sign: ' ', text: '}' },
    ]);
  });
  it('shows a new file as all additions', () => {
    expect(lineDiff('', '{}\n')).toEqual([{ sign: '+', text: '{}' }]);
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
    expect(litPath(e({}), 'r1')).toBe('src/a.ts');
    expect(litPath(e({}), 'r2')).toBeNull();
    expect(litPath(e({ repoId: null }), 'r1')).toBeNull();
    expect(litPath(e({ kind: 'toolStarted' }), 'r1')).toBeNull();
    expect(litPath(e({ relPath: null }), 'r1')).toBeNull();
  });
});
