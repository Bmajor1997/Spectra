import { describe, expect, it } from 'vitest';
import type { AgentEventKind, RunEvent } from '../bridge/types';
import { Conversation, MAX_ENTRIES, can_relay, has_answered } from './conversation';

const ev = (kind: AgentEventKind, relPath: string | null = null, agent: 'claude-code' | 'codex' = 'claude-code'): RunEvent => ({
  runId: 1,
  repoId: 'r',
  relPath,
  event: { agent, sessionId: 's', provenance: 'verified', receivedAt: 1, kind },
});

describe('unified conversation', () => {
  it('passes on only the answer of the newest run, which is the one Guardian still knows', () => {
    const runs = new Map([[4, { status: 'done' as const }]]);
    expect(can_relay(runs, 4)).toBe(true);
    expect(can_relay(runs, null)).toBe(false);
    expect(can_relay(runs, 3)).toBe(false);
    for (const status of ['running', 'failed', 'stopped', 'done'] as const) {
      const more = new Map([...runs, [9, { status }]]);
      expect(can_relay(more, 4)).toBe(false);
      expect(can_relay(more, 9)).toBe(status === 'done');
    }
    expect(can_relay(new Map(), 1)).toBe(false);
  });

  it('past its limit lets the oldest agent output go, keeps the prompt and counts what it let go', () => {
    const c = new Conversation();
    c.prompt(1, 'r', 'claude-code', 'walk through the parser', 1);
    for (let i = 0; i < MAX_ENTRIES + 50; i++) c.note('claude-code', 'message', `step ${i}`);
    expect(c.entries).toHaveLength(MAX_ENTRIES);
    expect(c.entries[0].text).toBe('walk through the parser');
    expect(c.entries[1].text).toBe('step 51');
    expect(c.entries.at(-1)?.text).toBe(`step ${MAX_ENTRIES + 49}`);
    expect(c.dropped).toBe(51);
  });
  it('lists a fast reply after its prompt, even when the reply arrived before the start call returned', () => {
    const c = new Conversation();
    const fx = c.apply(ev({ type: 'fileTouched', path: '/r/src/a.ts', op: 'edit' }, 'src/a.ts'));
    c.apply(ev({ type: 'agentMessage', text: 'Done already.' }));
    c.end({ runId: 1, agent: 'claude-code', ok: true } as never);
    // The star still lights at once; only the transcript waits for the prompt.
    expect(fx).toHaveLength(1);
    expect(c.entries).toHaveLength(0);
    c.prompt(1, 'r', 'claude-code', 'Quick one', 2);
    expect(c.entries.map((e) => e.kind)).toEqual(['prompt', 'file', 'message', 'system']);
    expect(c.running()).toHaveLength(0);
  });
  it('labels a prompt Spectra carried in a Relay conversation by who sent it', () => {
    const c = new Conversation();
    c.prompt(1, 'r', 'codex', 'turn text', 1, undefined, 'Relay · conversation 1');
    c.prompt(2, 'r', 'codex', 'mine', 2);
    expect(c.entries.map((e) => e.via)).toEqual(['Relay · conversation 1', undefined]);
  });
  it('interleaves the prompt with what the agent reported, and lights the touched star', () => {
    const c = new Conversation();
    c.prompt(1, 'r', 'claude-code', 'Fix the bug');
    c.apply(ev({ type: 'agentMessage', text: 'Looking.' }));
    c.apply(ev({ type: 'toolStarted', tool: 'Edit', toolUseId: 't1' }));
    const fx = c.apply(ev({ type: 'fileTouched', path: '/r/src/a.ts', op: 'edit' }, 'src/a.ts'));
    expect(fx).toEqual([{ path: 'src/a.ts', activity: 'touch', actor: 'claude' }]);
    expect(c.entries.map((e) => [e.speaker, e.kind])).toEqual([
      ['human', 'prompt'],
      ['claude-code', 'message'],
      ['claude-code', 'tool'],
      ['claude-code', 'file'],
    ]);
    expect(c.running()).toHaveLength(1);
  });

  it('a failed edit marks its file with an error; a later success resolves it', () => {
    const c = new Conversation();
    c.apply(ev({ type: 'toolStarted', tool: 'Edit', toolUseId: 't1' }));
    c.apply(ev({ type: 'fileTouched', path: 'src/a.ts', op: 'edit' }, 'src/a.ts'));
    expect(c.apply(ev({ type: 'toolCompleted', tool: 'Edit', toolUseId: 't1', ok: false }))).toEqual([
      { path: 'src/a.ts', activity: 'error', actor: 'claude', tool: 'Edit' },
    ]);
    c.apply(ev({ type: 'toolStarted', tool: 'Read', toolUseId: 'read' }));
    c.apply(ev({ type: 'fileTouched', path: 'src/a.ts', op: 'read' }, 'src/a.ts'));
    expect(c.apply(ev({ type: 'toolCompleted', tool: 'Read', toolUseId: 'read', ok: true }))).toEqual([]);
    c.apply(ev({ type: 'toolStarted', tool: 'Edit', toolUseId: 't2' }));
    c.apply(ev({ type: 'fileTouched', path: 'src/a.ts', op: 'edit' }, 'src/a.ts'));
    expect(c.apply(ev({ type: 'toolCompleted', tool: 'Edit', toolUseId: 't2', ok: true }))[0].activity).toBe('resolved');
  });

  it('marks the file of a refused or failed call, also outside the repository and before its prompt is known', () => {
    const c = new Conversation();
    c.apply(ev({ type: 'toolStarted', tool: 'Write', toolUseId: 't1' }));
    c.apply(ev({ type: 'fileTouched', path: '/etc/hosts', op: 'write' }));
    c.prompt(1, 'r', 'claude-code', 'Go');
    c.apply(ev({ type: 'toolCompleted', tool: 'Write', toolUseId: 't1', ok: false }));
    c.apply(ev({ type: 'fileTouched', path: 'src/b.ts', op: 'edit' }, 'src/b.ts'));
    expect(c.entries.filter((e) => e.kind === 'file').map((e) => e.ok)).toEqual([false, undefined]);
  });

  it('files outside the repository produce no visual effect', () => {
    const c = new Conversation();
    c.prompt(1, 'r', 'codex', 'Look around');
    expect(c.apply(ev({ type: 'fileTouched', path: '/etc/hosts', op: 'read' }, null, 'codex'))).toEqual([]);
    expect(c.entries[1].path).toBeUndefined();
  });

  it('records how a run ended', () => {
    const c = new Conversation();
    c.prompt(1, 'r', 'codex', 'Go');
    c.end({ runId: 1, repoId: 'r', agent: 'codex', ok: false, detail: 'not signed in' });
    expect(c.runs.get(1)?.status).toBe('failed');
    expect(c.entries.at(-1)?.text).toBe('not signed in');
    c.prompt(2, 'r', 'codex', 'Again');
    c.end({ runId: 2, repoId: 'r', agent: 'codex', ok: false, detail: null }, true);
    expect(c.runs.get(2)?.status).toBe('stopped');
    expect(c.running()).toEqual([]);
  });

  it('a run whose actions were refused is incomplete, and says how to allow them', () => {
    const c = new Conversation();
    c.prompt(1, 'r', 'claude-code', 'Go');
    c.end({ runId: 1, repoId: 'r', agent: 'claude-code', ok: true, refused: true, detail: null });
    expect(c.runs.get(1)?.status).toBe('incomplete');
    expect(has_answered(c.runs.get(1))).toBe(true);
    expect(c.entries.at(-1)).toMatchObject({ kind: 'error', ok: false });
    expect(c.entries.at(-1)?.text).toContain('May edit files');
    c.prompt(2, 'r', 'claude-code', 'Go');
    c.end({ runId: 2, repoId: 'r', agent: 'claude-code', ok: true, refused: false, detail: null });
    expect(c.runs.get(2)?.status).toBe('done');
  });

  it('keeps an end that arrives before the run is registered', () => {
    const c = new Conversation();
    c.end({ runId: 3, repoId: 'r', agent: 'codex', ok: false, detail: 'not signed in' });
    expect(c.entries).toEqual([]);
    c.prompt(3, 'r', 'codex', 'Go');
    expect(c.runs.get(3)?.status).toBe('failed');
    expect(c.running()).toEqual([]);
    expect(c.entries.map((e) => e.kind)).toEqual(['prompt', 'system', 'error']);
    expect(c.entries[1].text).toContain('CLI #3 · failed');
    c.end({runId:3,repoId:'r',agent:'codex',ok:true,detail:null});
    expect(c.runs.get(3)?.status).toBe('failed');
    expect(c.entries).toHaveLength(3);
  });
});
