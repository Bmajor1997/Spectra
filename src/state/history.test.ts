import { describe, expect, it } from 'vitest';
import { Conversation } from '../agents/conversation';
import type { HistoryRecord } from '../bridge';
import { MAX_SAVED, merged, repoOf, toRecords } from './history';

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
