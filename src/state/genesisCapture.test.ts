import { beforeEach, describe, expect, it, vi } from 'vitest';

const reads: Array<() => void> = [];
vi.mock('../bridge', () => ({
  bridge: {
    // Each read waits until the test releases it, to exercise ordering.
    readSource: (_repo: string, path: string) =>
      new Promise((resolve) => reads.push(() => resolve({ text: `text of ${path}`, size: 10, binary: false, truncated: false }))),
  },
}));

const { recordGenesis } = await import('./genesisCapture');
const { useGenesis } = await import('./genesis');
const { useAgents } = await import('./agents');

type Model = Parameters<typeof recordGenesis>[1];
const model = (paths: string[]) =>
  ({ byPath: new Map(paths.map((p, i) => [p, i])), nodes: paths.map(() => ({ kind: 'file' })) }) as unknown as Model;

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
    reads.splice(0).forEach((r) => r());
  }
};

describe('recordGenesis', () => {
  beforeEach(() => {
    useGenesis.getState().clear();
    useAgents.setState({ conversations: new Map() });
  });

  it('attributes only write reports from an agent console', async () => {
    const conversation = useAgents.getState().conversation('r/claude-code-1');
    conversation.note('claude-code', 'file', 'read a.ts', 'a.ts');
    conversation.note('claude-code', 'file', 'edit b.ts', 'b.ts');
    const done = recordGenesis('r', model([]), model(['a.ts', 'b.ts']), ['a.ts', 'b.ts']);
    await flush();
    await done;
    const by = Object.fromEntries(useGenesis.getState().changes.map((c) => [c.path, c.by]));
    expect(by['a.ts']).toBeNull();
    expect(by['b.ts']).toEqual({ agent: 'claude-code', slot: 1 });
  });

  it('records nothing when the model did not change', async () => {
    const same = model(['a.ts']);
    await recordGenesis('r', same, same, ['a.ts']);
    expect(useGenesis.getState().changes).toEqual([]);
  });

  it('keeps captures in the order the rescans were observed', async () => {
    const first = recordGenesis('r', model([]), model(['one.ts']), ['one.ts']);
    const second = recordGenesis('r', model(['one.ts']), model(['one.ts', 'two.ts']), ['two.ts']);
    await flush();
    await Promise.all([first, second]);
    const changes = useGenesis.getState().changes;
    expect(changes.map((c) => c.path)).toEqual(['two.ts', 'one.ts']);
    expect(changes[1].at).toBeLessThanOrEqual(changes[0].at);
  });

  it('after a burst too large to name, still lists every new and removed file and says edits may be missing', async () => {
    const done = recordGenesis('r', model(['old.ts', 'kept.ts']), model(['kept.ts', 'named.ts', 'unnamed.ts']), ['named.ts'], 70);
    await flush();
    await done;
    const g = useGenesis.getState();
    expect(g.changes.map((c) => `${c.kind} ${c.path}`).sort()).toEqual(['created named.ts', 'created unnamed.ts', 'deleted old.ts']);
    expect(g.unnamed).toEqual({ r: 70 });
    g.clear();
    expect(useGenesis.getState().unnamed).toEqual({});
  });

  it('records a removal or creation an earlier rescan already showed before its report arrived', async () => {
    // The rescan for a.ts already omits b.ts and shows c.ts; their own report comes later.
    const done = recordGenesis('r', model(['a.ts', 'b.ts']), model(['a.ts', 'c.ts']), ['a.ts']);
    await flush();
    await done;
    expect(useGenesis.getState().changes.map((c) => `${c.kind} ${c.path}`).sort()).toEqual([
      'created c.ts',
      'deleted b.ts',
      'modified a.ts',
    ]);
  });

  it('does not credit an agent for a report made after the change was seen', async () => {
    const conversation = useAgents.getState().conversation('r/codex-1');
    conversation.note('codex', 'file', 'edit late.ts', 'late.ts', Date.now() + 5_000);
    const done = recordGenesis('r', model([]), model(['late.ts']), ['late.ts']);
    await flush();
    await done;
    expect(useGenesis.getState().changes[0].by).toBeNull();
  });
});
