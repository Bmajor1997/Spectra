import { afterEach, describe, expect, it, vi } from 'vitest';

// The watcher, with the desktop bridge and the scene store replaced by small stand-ins.
const changed: Array<(e: { repoId: string; paths: string[]; more: number; git: boolean }) => void> = [];
const scenes: Array<{ id: string }> = [];
vi.mock('../bridge', () => ({
  bridge: {
    canWatch: true,
    watchRepository: () => Promise.resolve(true),
    onRepositoryChanged: (f: (typeof changed)[number]) => (changed.push(f), () => {}),
    rescan: () => Promise.resolve(scenes.shift()),
  },
}));
const recorded: Array<{ before: unknown; after: unknown }> = [];
vi.mock('./genesisCapture', () => ({
  recordGenesis: (_repo: string, before: unknown, after: unknown) => (recorded.push({ before, after }), Promise.resolve()),
}));
vi.mock('./store', async () => {
  const { create } = await import('zustand');
  const useSpectra = create<{
    repoId: string | null;
    loading: boolean;
    model: { name: string; byPath: Map<string, number> } | null;
    setRepository(r: { scene: { id: string } }): void;
    recordActivity(): void;
  }>((set) => ({
    repoId: 'r',
    loading: false,
    model: { name: 'opened', byPath: new Map() },
    setRepository: ({ scene }) => set({ model: { name: scene.id, byPath: new Map() } }),
    recordActivity: () => {},
  }));
  return { useSpectra };
});

const { connectWatcher } = await import('./watch');
const { useSpectra } = await import('./store');
const name = (m: unknown) => (m as { name: string } | null)?.name;

afterEach(() => vi.useRealTimers());

describe('Genesis baseline', () => {
  it('compares with the scene it last recorded, not one a foreground refresh replaced', async () => {
    vi.useFakeTimers();
    scenes.push({ id: 'caught-up' }, { id: 'after-watcher' });
    const stop = connectWatcher();
    await vi.advanceTimersByTimeAsync(0); // watch starts; the catch-up rescan runs
    expect(recorded.map((r) => [name(r.before), name(r.after)])).toEqual([['opened', 'caught-up']]);
    // A Git action refreshes the scene in the foreground before the watcher reports.
    useSpectra.setState({ model: { name: 'after-git-action', byPath: new Map() } } as never);
    changed.forEach((f) => f({ repoId: 'r', paths: ['a.ts'], more: 0, git: false }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(recorded.map((r) => [name(r.before), name(r.after)])).toEqual([
      ['opened', 'caught-up'],
      ['caught-up', 'after-watcher'],
    ]);
    stop();
  });
});
