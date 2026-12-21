import { afterEach, describe, expect, it, vi } from 'vitest';
import { Conversation } from '../agents/conversation';
import { bridge, type HistoryRecord } from '../bridge';
import { MAX_SAVED, merged, repoOf, toRecords, useHistory } from './history';

const saved: HistoryRecord[] = [{ at: 1, speaker: 'human', kind: 'prompt', text: 'earlier', runId: 3 }];

describe('conversation history', () => {
  it('records only what the transcript shows', () => {
    const c = new Conversation();
    c.prompt(7, 'r1', 'codex', 'Explain', 10);
    c.note('codex', 'file', 'edit src/a.ts', 'src/a.ts', 11);
    expect(toRecords(c.entries)).toEqual([
      { at: 10, speaker: 'human', kind: 'prompt', text: 'Explain', runId: 7 },
      { at: 11, speaker: 'codex', kind: 'file', text: 'edit src/a.ts', path: 'src/a.ts' },
    ]);
  });

  it('appends this launch after saved lines and keeps the newest', () => {
    const c = new Conversation();
    c.prompt(1, 'r1', 'codex', 'now', 20);
    expect(merged(saved, c.entries).map((r) => r.text)).toEqual(['earlier', 'now']);
    const many = Array.from({ length: MAX_SAVED }, (_, i) => ({ ...saved[0], at: i }));
    const out = merged(many, c.entries);
    expect(out).toHaveLength(MAX_SAVED);
    expect(out.at(-1)?.text).toBe('now');
  });

  it('skips lines from before a clear', () => {
    const c = new Conversation();
    c.prompt(1, 'r1', 'codex', 'before', 1);
    const cut = c.entries.at(-1)!.id;
    c.prompt(2, 'r1', 'codex', 'after', 2);
    expect(merged([], c.entries, cut).map((r) => r.text)).toEqual(['after']);
  });

  it('derives the repository from an address', () => {
    expect(repoOf('r0123456789abcdef/CL-01')).toBe('r0123456789abcdef');
  });
});

describe('saving switched off', () => {
  const repo = 'r0123456789abcdef';
  const key = `${repo}/CX-01`;
  const setup = () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    Object.defineProperty(bridge, 'canSaveHistory', { value: true, configurable: true });
    const load = vi.spyOn(bridge, 'loadHistory').mockResolvedValue({});
    const write = vi.spyOn(bridge, 'saveHistory').mockResolvedValue();
    useHistory.setState({ enabled: true, off: [], saved: new Map(), since: new Map(), error: null });
    return { load, write };
  };
  const at = (t: number) => (vi.setSystemTime(t), t);
  const texts = (write: ReturnType<typeof setup>['write']) => write.mock.calls.at(-1)![2].map((r) => r.text);
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('never writes lines from while it was off, even when no save ran while it was off', async () => {
    const { write } = setup();
    const c = new Conversation();
    at(1000);
    useHistory.getState().setEnabled(false);
    c.prompt(1, repo, 'codex', 'secret while off', at(1500));
    at(2000);
    useHistory.getState().setEnabled(true); // No save ran in between.
    c.prompt(2, repo, 'codex', 'after', at(2500));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    expect(texts(write)).toEqual(['after']);
    write.mockRejectedValueOnce(new Error('disk full'));
    expect(await useHistory.getState().save(key, c)).toBe(false);
  });

  it('keeps lines saved before it was turned off', async () => {
    const { write } = setup();
    const c = new Conversation();
    c.prompt(1, repo, 'codex', 'A', at(1000));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    at(2000);
    useHistory.getState().setEnabled(false);
    c.prompt(2, repo, 'codex', 'B', at(2500));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    at(3000);
    useHistory.getState().setEnabled(true);
    c.prompt(3, repo, 'codex', 'C', at(3500));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    expect(texts(write)).toEqual(['A', 'C']);
  });

  it('a delete during a pending load stops that load and its save from bringing lines back', async () => {
    const { load, write } = setup();
    let finish: (v: Record<string, HistoryRecord[]>) => void = () => {};
    load.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const clearDisk = vi.spyOn(bridge, 'clearHistory').mockResolvedValue();
    const c = new Conversation();
    c.prompt(1, repo, 'codex', 'live', at(1000));
    const pendingSave = useHistory.getState().save(key, c);
    await useHistory.getState().clear(repo, new Map([[key, c]]));
    finish({ [key]: saved });
    expect(await pendingSave).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(clearDisk).toHaveBeenCalled();
    expect(useHistory.getState().saved.get(repo)?.size).toBe(0);
  });
});
