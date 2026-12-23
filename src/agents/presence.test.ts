import { describe, expect, it } from 'vitest';
import { Conversation } from './conversation';
import { MAX_SPHERES, presences } from './presence';

const byPath = new Map([['', 0], ['src', 1], ['src/a.ts', 2], ['b.ts', 3]]);
function session(agent: 'claude-code' | 'codex', run: number, path: string | null, at = 1) {
  const c = new Conversation();
  c.prompt(run, 'r', agent, 'go', at);
  if (path)
    c.apply({ runId: run, repoId: 'r', relPath: path, event: { agent, receivedAt: at, kind: { type: 'fileTouched', op: 'edit', path } } } as never);
  return c;
}

describe('agent places in the 3D view', () => {
  it('rests at the last observed file and stays after the run ends', () => {
    const c = session('claude-code', 1, 'src/a.ts');
    expect(presences([['r/CL-01', c]], 'r', byPath)).toEqual([
      { key: 'r/CL-01', id: 'CL-01', agent: 'claude-code', slot: 1, node: 2, working: true },
    ]);
    c.end({ runId: 1, repoId: 'r', agent: 'claude-code', ok: true, detail: null }, false);
    expect(presences([['r/CL-01', c]], 'r', byPath)[0]).toMatchObject({ node: 2, working: false });
  });
  it('draws nothing for a session that touched no file, or another repository', () => {
    expect(presences([['r/CL-01', session('claude-code', 1, null)]], 'r', byPath)).toEqual([]);
    expect(presences([['other/CL-01', session('claude-code', 1, 'b.ts')]], 'r', byPath)).toEqual([]);
    expect(presences([['r/CL-01', session('claude-code', 1, 'b.ts')]], null, byPath)).toEqual([]);
  });
  it('uses the nearest folder for a file that is not in the scene', () => {
    expect(presences([['r/CX-01', session('codex', 1, 'src/gone/x.ts')]], 'r', byPath)[0].node).toBe(1);
  });
  it('is bounded, with working sessions first', () => {
    const many = Array.from({ length: 40 }, (_, i): [string, Conversation] => {
      const c = session('codex', i + 1, 'b.ts', i);
      if (i !== 3) c.end({ runId: i + 1, repoId: 'r', agent: 'codex', ok: true, detail: null }, false);
      return [`r/CX-${String(i + 1).padStart(2, '0')}`, c];
    });
    const list = presences(many, 'r', byPath);
    expect(list).toHaveLength(MAX_SPHERES);
    expect(list[0].id).toBe('CX-04');
  });
});
