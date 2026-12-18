import { draftKey, getDraft } from './drafts';
import { address, overlap, providers } from '../agents/participants';
import { create } from 'zustand';
import { bridge, type AgentAvailability, type AgentKind, type RunEnded, type RunEvent } from '../bridge';
import { AGENT_NAME, Conversation } from '../agents/conversation';
import type { Actor } from '../scene/activity';
import { useDiagnostics } from './diagnostics';
import { useSpectra } from './store';

/** A comet in flight toward a star. Consumed by render/Comets.tsx. */
export interface Comet {
  actor: Actor;
  target: number;
  /** performance.now() / 1000 at launch. */
  at: number;
}
export const comets: Comet[] = [];

interface AgentsState {
  /** Conversations keyed by repository, provider and session slot. */
  conversations: Map<string, Conversation>;
  /** Bumped whenever a conversation changes. */
  version: number;
  availability: AgentAvailability[] | null;
  stopping: Set<number>;
  consoleOpen: boolean;
  agent: AgentKind;
  slot: number;
  drafts: Map<string, string>;
  unread: Set<string>;
  selectSession(agent: AgentKind, slot: number): void;
  key(): string;
  /** Bumped when the draft is prefilled, so the composer can refocus. */
  draftSeq: number;
  setConsole(open: boolean): void;
  setAgent(agent: AgentKind): void;
  setDraft(text: string): void;
  /** Open the console addressed to an agent about a file or folder. Nothing is sent until the user presses Send. */
  ask(agent: AgentKind, path: string): void;
  conversation(repoId: string): Conversation;
  refreshAvailability(): Promise<void>;
  send(agent: AgentKind, prompt: string, continueConversation: boolean): Promise<void>;
  stop(runId: number): Promise<void>;
  newConversation(agent: AgentKind): Promise<void>;
  ingest(e: RunEvent): void;
  ended(e: RunEnded): void;
  /** The user changed a file themselves (source editor). */
  humanEdited(path: string): void;
}

export const useAgents = create<AgentsState>((set, get) => ({
  conversations: new Map(),
  version: 0,
  availability: null,
  stopping: new Set(),
  consoleOpen: false,
  agent: 'claude-code',
  slot: 1,
  drafts: new Map(),
  unread: new Set(),
  key: () => address(useSpectra.getState().repoId ?? '', get().agent, get().slot),
  selectSession(agent, slot) {
    const unread = new Set(get().unread);
    unread.delete(address(useSpectra.getState().repoId ?? '', agent, slot));
    set({ agent, slot, unread });
  },
  draftSeq: 0,
  setConsole: (consoleOpen) => {
    if (consoleOpen) get().selectSession(get().agent, get().slot);
    set({ consoleOpen });
  },
  setAgent: (agent) => get().selectSession(agent, 1),
  setDraft: (draft) => set({ drafts: new Map(get().drafts).set(get().key(), draft) }),
  ask(agent, path) {
    const ref = path ? `\`${path}\`` : 'this repository';
    get().setAgent(agent);
    get().setDraft((get().drafts.get(get().key()) ?? '') + `Regarding ${ref}: `);
    set((s) => ({ consoleOpen: true, draftSeq: s.draftSeq + 1 }));
  },
  conversation(repoId) {
    let c = get().conversations.get(repoId);
    if (!c) {
      c = new Conversation();
      get().conversations.set(repoId, c);
    }
    return c;
  },
  async refreshAvailability() {
    set({ availability: await bridge.agentAvailability().catch(() => []) });
  },
  async send(agent, prompt, continueConversation) {
    const repoId = useSpectra.getState().repoId;
    if (!repoId) throw new Error('Open a repository first.');
    const slot = get().slot;
    const key = address(repoId, agent, slot);
    if (get().conversation(key).running().length) throw Error('This session is busy');
    const runId = await providers.dispatch(agent, repoId, slot, prompt, continueConversation);
    const drafts = new Map(get().drafts);
    if (drafts.get(key) === prompt) drafts.delete(key);
    set({ drafts });
    get().conversation(key).prompt(runId, repoId, agent, prompt.trim());
    set((s) => ({ version: s.version + 1 }));
  },
  async stop(runId) {
    set((s) => ({ stopping: new Set(s.stopping).add(runId) }));
    await bridge.stopAgentRun(runId);
  },
  async newConversation(agent) {
    const repoId = useSpectra.getState().repoId;
    if (!repoId) return;
    const slot = get().slot;
    const key = address(repoId, agent, slot);
    await bridge.newAgentConversation(repoId, agent, slot);
    get().conversation(key).note(agent, 'system', `New ${AGENT_NAME[agent]} conversation.`);
    set((s) => ({ version: s.version + 1 }));
  },
  ingest(e) {
    if (!e.slot) return;
    const key = address(e.repoId, e.event.agent, e.slot);
    if (!get().consoleOpen || get().key() !== key) set({ unread: new Set(get().unread).add(key) });
    const conversation = get().conversation(key);
    const effects = conversation.apply(e);
    if (
      e.relPath &&
      e.event.kind.type === 'fileTouched' &&
      ['write', 'create', 'edit', 'delete'].includes(e.event.kind.op)
    ) {
      const others = overlap(get().conversations, e.repoId, key, e.relPath, e.event.receivedAt);
      if (getDraft(draftKey(e.repoId, e.relPath))) others.push('unsaved human draft');
      if (others.length)
        conversation.note(
          e.event.agent,
          'system',
          `Possible overlap with ${others.join(', ')} on ${e.relPath}. Compare changes in Git before saving.`,
          e.relPath,
        );
    }
    const spectra = useSpectra.getState();
    // Tool failures the agent reported are diagnostics (with the session as evidence).
    const diagnostics = useDiagnostics.getState();
    for (const fx of effects) {
      if (fx.activity === 'error') diagnostics.agentFailed(e.repoId, fx.path, e.event.agent, e.runId, fx.tool ?? 'A tool');
      else if (fx.activity === 'resolved' && fx.tool && fx.failedRun !== undefined) diagnostics.agentResolved(e.repoId, fx.path, e.event.agent, fx.tool, fx.failedRun);
    }
    // Visual effects only for the repository on screen.
    if (spectra.repoId === e.repoId && spectra.model) {
      for (const fx of effects) {
        if (fx.activity === 'error' || fx.activity === 'resolved') continue;
        spectra.recordActivity(fx.path, fx.activity, fx.actor);
        const target = spectra.model.byPath.get(fx.path);
        if (fx.comet && target !== undefined && !spectra.prefs.reducedMotion) {
          comets.push({ actor: fx.actor, target, at: performance.now() / 1000 });
          if (comets.length > 48) comets.shift();
        }
      }
    }
    set((s) => ({ version: s.version + 1 }));
  },
  ended(e) {
    const stopped = get().stopping.has(e.runId);
    if (!e.slot) return;
    get()
      .conversation(address(e.repoId, e.agent, e.slot))
      .end(e, stopped);
    set((s) => ({ version: s.version + 1 }));
  },
  humanEdited(path) {
    const spectra = useSpectra.getState();
    if (!spectra.repoId || !spectra.model) return;
    spectra.recordActivity(path, 'touch', 'human');
    const target = spectra.model.byPath.get(path);
    if (target !== undefined && !spectra.prefs.reducedMotion)
      comets.push({ actor: 'human', target, at: performance.now() / 1000 });
    const human = spectra.repoId + '/human';
    const others = overlap(get().conversations, spectra.repoId, human, path, Date.now());
    get().conversation(human).note('human', 'file', `saved ${path}`, path);
    get()
      .conversation(get().key())
      .note(
        'human',
        'file',
        `Saved ${path}${others.length ? ' · Possible overlap with ' + others.join(', ') : ''}`,
        path,
      );
    set((s) => ({ version: s.version + 1 }));
  },
}));

/** Connect the bridge's run events to the store (call once). */
export function connectAgentEvents(): () => void {
  const { ingest, ended } = useAgents.getState();
  return bridge.onAgentEvents(ingest, ended);
}
