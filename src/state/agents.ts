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
  /** One conversation per repository (by repoId). */
  conversations: Map<string, Conversation>;
  /** Bumped whenever a conversation changes. */
  version: number;
  availability: AgentAvailability[] | null;
  stopping: Set<number>;
  consoleOpen: boolean;
  agent: AgentKind;
  draft: string;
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
  draft: '',
  draftSeq: 0,
  setConsole: (consoleOpen) => set({ consoleOpen }),
  setAgent: (agent) => set({ agent }),
  setDraft: (draft) => set({ draft }),
  ask(agent, path) {
    const ref = path ? `\`${path}\`` : 'this repository';
    set((s) => ({ consoleOpen: true, agent, draft: `Regarding ${ref}: `, draftSeq: s.draftSeq + 1 }));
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
    const runId = await bridge.startAgentRun(repoId, agent, prompt, continueConversation);
    get().conversation(repoId).prompt(runId, repoId, agent, prompt.trim());
    set((s) => ({ version: s.version + 1 }));
  },
  async stop(runId) {
    set((s) => ({ stopping: new Set(s.stopping).add(runId) }));
    await bridge.stopAgentRun(runId);
  },
  async newConversation(agent) {
    const repoId = useSpectra.getState().repoId;
    if (!repoId) return;
    await bridge.newAgentConversation(repoId, agent);
    get().conversation(repoId).note(agent, 'system', `New ${AGENT_NAME[agent]} conversation.`);
    set((s) => ({ version: s.version + 1 }));
  },
  ingest(e) {
    const effects = get().conversation(e.repoId).apply(e);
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
    get().conversation(e.repoId).end(e, stopped);
    set((s) => ({ version: s.version + 1 }));
  },
  humanEdited(path) {
    const spectra = useSpectra.getState();
    if (!spectra.repoId || !spectra.model) return;
    spectra.recordActivity(path, 'touch', 'human');
    const target = spectra.model.byPath.get(path);
    if (target !== undefined && !spectra.prefs.reducedMotion) comets.push({ actor: 'human', target, at: performance.now() / 1000 });
    get().conversation(spectra.repoId).note('human', 'file', `saved ${path}`, path);
    set((s) => ({ version: s.version + 1 }));
  },
}));

/** Connect the bridge's run events to the store (call once). */
export function connectAgentEvents(): () => void {
  const { ingest, ended } = useAgents.getState();
  return bridge.onAgentEvents(ingest, ended);
}
