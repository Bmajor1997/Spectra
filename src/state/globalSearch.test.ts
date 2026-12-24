import { describe, expect, it } from 'vitest';
import { global_search, is_incident, parse_session_key, snippet, type Sources } from './globalSearch';

const src: Sources = {
  sessions: [
    { agent: 'claude-code', slot: 1, label: 'Claude Code CL-01', running: true },
    { agent: 'codex', slot: 2, label: 'Codex CX-02', running: false },
  ],
  messages: [
    {
      agent: 'claude-code',
      slot: 1,
      label: 'Claude Code CL-01',
      id: 1,
      at: 10,
      from: 'You',
      text: 'Please cap the parser buffer',
    },
    {
      agent: 'claude-code',
      slot: 1,
      label: 'Claude Code CL-01',
      id: 2,
      at: 20,
      from: 'Claude Code',
      text: 'The parser should cap Content-Length at 1 MiB.',
    },
    { agent: 'codex', slot: 2, label: 'Codex CX-02', id: 1, at: 5, from: 'Codex', text: 'Unrelated reply' },
  ],
  assignments: [
    { id: 3, title: 'Harden the HTTP parser', objective: 'Reject oversized bodies', status: 'Active' },
    { id: 4, title: 'Docs', objective: 'Explain the parser limits', status: 'Planned' },
  ],
  risks: [],
  incidents: [
    {
      seq: 9,
      event: 'quarantine',
      atMs: 50,
      category: 'Quarantine',
      severity: 'high',
      outcome: 'Agent quarantined',
      actor: 'CX-02',
      resource: 'run #4 · CX-02',
    },
    {
      seq: 8,
      event: 'turn-sent',
      atMs: 40,
      category: 'Communication',
      severity: 'informational',
      outcome: 'Turn sent',
      actor: 'CX-02',
      resource: 'talk 1',
    },
  ],
};

describe('global search', () => {
  it('finds nothing for an empty query', () => {
    expect(global_search(src, '  ')).toEqual([]);
  });

  it('finds conversations by every word, newest first, opening the session', () => {
    const hits = global_search(src, 'parser cap').filter((h) => h.kind === 'conversation');
    expect(hits.map((h) => h.id)).toEqual(['message-claude-code-1-2', 'message-claude-code-1-1']);
    expect(hits[0]).toMatchObject({
      detail: 'Claude Code · Claude Code CL-01',
      target: { kind: 'session', agent: 'claude-code', slot: 1 },
    });
  });

  it('ranks an assignment title match above an objective match', () => {
    const hits = global_search(src, 'parser').filter((h) => h.kind === 'assignment');
    expect(hits.map((h) => h.title)).toEqual(['Assignment 3: Harden the HTTP parser', 'Assignment 4: Docs']);
    expect(hits[1].detail).toBe('Explain the parser limits');
    expect(hits[0].target).toEqual({ kind: 'mission' });
  });

  it('finds agent sessions by name', () => {
    expect(
      global_search(src, 'cx-02')
        .filter((h) => h.kind === 'agent')
        .map((h) => h.title),
    ).toEqual(['Codex CX-02 session']);
  });

  it('lists only incidents, not routine Guardian activity', () => {
    const hits = global_search(src, 'cx-02').filter((h) => h.kind === 'incident');
    expect(hits.map((h) => h.id)).toEqual(['incident-9']);
    // To the incident as it was then. One that is about none opens the list alone.
    expect(hits[0].target).toEqual({ kind: 'incidents', incident: 'CX-02', at: 50 });
    const held = { ...src.incidents[0], event: 'talk-held', actor: 'CX-01', resource: 'talk 3 · CX-01 → CL-02' };
    const blocked = { ...src.incidents[0], event: 'other', actor: 'CX-01' };
    const to = (i: typeof held) => global_search({ ...src, incidents: [i] }, 'cx-01').find((h) => h.kind === 'incident')!.target;
    expect(to(held)).toMatchObject({ incident: 'talk-3' });
    expect(to(blocked)).toMatchObject({ incident: undefined });
    expect(is_incident({ severity: 'low', category: 'Emergency stop' })).toBe(true);
    expect(is_incident({ severity: 'moderate', category: 'Policy' })).toBe(false);
  });

  it('caps hits per kind', () => {
    const many: Sources = {
      ...src,
      messages: Array.from({ length: 9 }, (_, i) => ({ ...src.messages[1], id: i, at: i })),
    };
    expect(global_search(many, 'parser', 3).filter((h) => h.kind === 'conversation')).toHaveLength(3);
  });

  it('makes a one-line snippet around the match', () => {
    const long = `${'a '.repeat(100)}needle ${'b '.repeat(100)}`;
    const s = snippet(long, 'needle', 40);
    expect(s).toContain('needle');
    expect(s.startsWith('…') && s.endsWith('…')).toBe(true);
    expect(snippet('short\ntext', 'x')).toBe('short text');
  });

  it('reads the console conversation keys of the open repository only', () => {
    expect(parse_session_key('r1/CL-02', 'r1')).toEqual({ agent: 'claude-code', slot: 2 });
    expect(parse_session_key('r1/CX-10', 'r1')).toEqual({ agent: 'codex', slot: 10 });
    expect(parse_session_key('r2/CL-02', 'r1')).toBeNull();
    expect(parse_session_key('r1/XX-01', 'r1')).toBeNull();
  });
});
