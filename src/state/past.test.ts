import { describe, expect, it } from 'vitest';
import type { HistoryRecord, RelayLogEntry, TimelineEntry } from '../bridge';
import { past_decisions, file_histories, handoffs, last_match, past_conversations } from './past';

const line = (at: number, text: string): HistoryRecord => ({ at, speaker: 'human', kind: 'prompt', text });
const entry = (over: Partial<TimelineEntry>): TimelineEntry => ({
  atMs: 1,
  category: 'File',
  event: 'file-reported',
  outcome: 'Changed (reported)',
  severity: 'informational',
  actor: 'CL-01',
  source: 'reported',
  summary: 'x',
  ...over,
});

describe('past conversations', () => {
  it('join what earlier launches saved with this one, the most recent first', () => {
    const saved = new Map([
      ['r/CL-01', [line(1, 'one'), line(2, 'two')]],
      ['r/CX-01', [line(5, 'five')]],
      ['r/CX-02', []],
    ]);
    const list = past_conversations('r', saved, [
      ['r/CL-01', [line(9, 'nine')]],
      ['r/CL-02', [line(3, 'three')]],
      ['other/CL-01', [line(99, 'not here')]],
    ]);
    expect(list.map((c) => [c.key, c.records.length, c.earlier])).toEqual([
      ['r/CL-01', 3, 2],
      ['r/CX-01', 1, 1],
      ['r/CL-02', 1, 0],
    ]);
    // The saved lines themselves are not touched: they are written back as they are.
    expect(saved.get('r/CL-01')).toHaveLength(2);
  });

  it('find the newest line with a text or a path', () => {
    const records = [line(1, 'Fix the Cache'), { ...line(2, 'edit'), path: 'src/cache.ts' }, line(3, 'done')];
    expect(last_match(records, 'cache')?.at).toBe(2);
    expect(last_match(records, ' ')?.at).toBe(3);
    expect(last_match(records, 'nowhere')).toBeNull();
  });
});

describe('the timeline by file and by decision', () => {
  it('lists each file once, the last one changed first, with everyone who changed it', () => {
    const files = file_histories([
      entry({ atMs: 1, path: 'a.ts' }),
      entry({ atMs: 2, path: 'b.ts' }),
      entry({ atMs: 3, path: 'a.ts', actor: 'You', event: 'file-saved' }),
      entry({ atMs: 4, event: 'agent-message' }),
      // A scan names files; it does not change them.
      entry({ atMs: 5, event: 'risk-found', path: 'c.ts', actor: 'You' }),
      entry({ atMs: 6, event: 'risk-found', path: 'b.ts', actor: 'You' }),
    ]);
    expect(files.map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
    expect(files[0].entries.map((e) => e.atMs)).toEqual([3, 1]);
    expect(files[0].actors).toEqual(['You', 'CL-01']);
  });

  it('keeps answers and refusals, not requests or work', () => {
    const list = past_decisions(
      ['launch-request', 'launch-approved', 'file-reported', 'operation-denied', 'launch-over-ceiling'].map(
        (event, i) => entry({ event, atMs: i }),
      ),
    );
    expect(list.map((e) => e.event)).toEqual(['launch-over-ceiling', 'operation-denied', 'launch-approved']);
  });

  it('leaves out no refusal', () => {
    const refusals = [
      'operation-refused-by-policy',
      'blocked',
      'sharing-blocked',
      'talk-turn-refused',
      'assignment-run-refused',
      'assignment-relay-refused',
    ];
    expect(past_decisions(refusals.map((event) => entry({ event })))).toHaveLength(refusals.length);
  });

  it('shows a handoff once when it is both saved and in this launch', () => {
    const h = (id: string, at: number, status: RelayLogEntry['status'] = 'started') =>
      ({ id, at, status }) as RelayLogEntry;
    const list = handoffs([h('a', 5, 'denied')], [h('a', 5), h('b', 9)]);
    expect(list.map((e) => [e.id, e.status])).toEqual([
      ['b', 'started'],
      ['a', 'denied'],
    ]);
  });
});
