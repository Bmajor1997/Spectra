import { it, expect } from 'vitest';
import { agent, methods } from '@agentclientprotocol/sdk';
import { with_acp } from './acp';
import { Providers, session_address, participant, overlapping_edits, matches_participant } from './participants';
import { useAgents } from '../state/agents';
import { useSpectra } from '../state/store';

it('rejects duplicate registration and undeclared capabilities', () => {
  const r = new Providers();
  const adapter = {
    id: 'local',
    symbol: 'LC',
    protocol: 'acp' as const,
    start: async () => 1,
    capabilities: ['prompt'],
  };
  r.register(adapter);
  expect(r.require('local', 'prompt').symbol).toBe('LC');
  expect(() => r.register(adapter)).toThrow();
  expect(() => r.require('local', 'approve')).toThrow();
});
it('separates worktrees, providers, same-provider composers and transcripts', () => {
  useSpectra.setState({ repoId: 'one' });
  const s = useAgents.getState();
  s.select_session('codex', 1);
  s.set_draft('first');
  s.select_session('codex', 2);
  s.set_draft('second');
  expect(participant('codex', 2)).toBe('CX-02');
  expect(useAgents.getState().drafts.get(session_address('one', 'codex', 1))).toBe('first');
  expect(useAgents.getState().drafts.get(session_address('one', 'codex', 2))).toBe('second');
  expect(session_address('one', 'codex', 2)).not.toBe(session_address('two', 'codex', 2));
  // Every run's transcript starts at its prompt.
  s.conversation(session_address('one', 'codex', 1)).prompt(4, 'one', 'codex', 'go', 0);
  s.ingest({
    slot: 1,
    repoId: 'one',
    runId: 4,
    relPath: null,
    event: {
      agent: 'codex',
      sessionId: 's',
      provenance: 'verified',
      receivedAt: 1,
      kind: { type: 'agentMessage', text: 'only first' },
    },
  });
  expect(s.conversation(session_address('one', 'codex', 1)).entries.at(-1)?.text).toBe('only first');
  expect(s.conversation(session_address('one', 'codex', 2)).entries).toHaveLength(0);
  expect(s.conversation(session_address('one', 'claude-code', 1)).entries).toHaveLength(0);
});
it('exchanges ACP v1 prompts and scoped chunks with an official SDK peer', async () => {
  const chunks: string[] = [];
  const peer = agent({ name: 'controlled-peer' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
    .onRequest(methods.agent.session.new, () => ({ sessionId: 'peer-1' }))
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      for (const sessionId of ['other', ctx.params.sessionId]) {
        await ctx.client.notify(methods.client.session.update, {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: sessionId } },
        });
      }
      return { stopReason: 'end_turn' as const };
    });
  const result = await with_acp(
    peer,
    '/tmp',
    (text) => chunks.push(text),
    (s) => s.prompt('hello'),
  );
  expect(result).toBe('end_turn');
  expect(chunks).toEqual(['peer-1']);
});

it('warns only about recent same-root writes, not reads or older observations', () => {
  const entries = ['edit x', 'read x', 'write x', 'delete x'].map((text, i) => ({
    kind: 'file',
    path: 'x',
    text,
    at: i === 3 ? 0 : 400000,
  }));
  const observed = new Map(entries.map((e, i) => [(i === 2 ? 'else' : 'one') + '/CX-0' + i, { entries: [e] }]));
  expect(overlapping_edits(observed, 'one', 'one/CL-01', 'x', 400005)).toEqual(['CX-00']);
});
it('refuses a different ACP protocol version before opening sessions', async () => {
  const peer = agent({ name: 'wrong-version' }).onRequest(methods.agent.initialize, () => ({
    protocolVersion: 2,
    agentCapabilities: {},
  }));
  await expect(
    with_acp(
      peer,
      '/tmp',
      () => {},
      async () => true,
    ),
  ).rejects.toThrow();
});

it('passes on edit access only when the user chose it for that run', async () => {
  const manager = new Providers();
  const calls: unknown[][] = [];
  manager.register({
    id: 'test',
    symbol: 'TS',
    protocol: 'native',
    capabilities: ['prompt'],
    async start(...args) {
      calls.push(args);
      return 1;
    },
  });
  await manager.dispatch('test', 'work', 1, 'A', false);
  await manager.dispatch('test', 'work', 1, 'A', false, undefined, undefined, true);
  await manager.dispatch('test', 'work', 1, 'A', false);
  expect(calls.map((c) => c[6])).toEqual([undefined, true, undefined]);
});

it('routes concurrent launches separately and rejects duplicate pending launches', async () => {
  const manager = new Providers();
  const calls: string[] = [];
  manager.register({
    id: 'test',
    symbol: 'TS',
    protocol: 'native',
    capabilities: ['prompt'],
    async start(repo, slot, text) {
      calls.push([repo, slot, text].join('/'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      return slot;
    },
  });
  const first = manager.dispatch('test', 'work', 1, 'A', false);
  const second = manager.dispatch('test', 'work', 2, 'B', false);
  await expect(manager.dispatch('test', 'work', 1, 'C', false)).rejects.toThrow();
  expect(await Promise.all([first, second])).toEqual([1, 2]);
  expect(calls).toEqual(['work/1/A', 'work/2/B']);
  expect(matches_participant('cx-02', 'AI CX-02 Codex', 'active')).toBe(true);
  expect(matches_participant('human', 'AI CX-02 Codex', 'active')).toBe(false);
});
