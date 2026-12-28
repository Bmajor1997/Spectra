import { relay, endpoints, scope_key, type Assignment } from '../agents/relay';
import { draft_key, get_draft } from './drafts';
import { session_address, overlapping_edits, participant, providers } from '../agents/participants';
import { useGenesis } from './genesis';
import { create } from 'zustand';
import { bridge, type AgentAvailability, type AgentKind, type RunEnded, type RunEvent } from '../bridge';
import { AGENT_NAME, Conversation, can_relay } from '../agents/conversation';
import { COMPLETED_MS } from '../agents/presence';
import type { Actor } from '../scene/activity';
import { useDiagnostics } from './diagnostics';
import { persist_relay } from './relayLog';
import { useSpectra } from './store';
import type { TurnStarted } from '../agents/talks';
import { refresh_guardian, require_room } from './guardian';
import { hides_console, useShell } from './shell';
import { surfaces } from '../ui/operating';

/** A comet in flight toward a star. Consumed by render/AgentActivity.tsx. */
export interface Comet {
  actor: Actor;
  /** Star index, refreshed from `path` each frame: a rescan can renumber stars. */
  target: number;
  path: string;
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
  consoleOpen: boolean;
  agent: AgentKind;
  slot: number;
  /** The console writes to a group of agents instead of the selected session. */
  group: boolean;
  set_group(group: boolean): void;
  drafts: Map<string, string>;
  unread: Set<string>;
  select_session(agent: AgentKind, slot: number): void;
  /** The console is on screen: open, shown by the layout and not covered by a workspace page. */
  shown(): boolean;
  /** Leave a layout, page or Replay that hides the console for a place that shows it. */
  reveal(): void;
  /** Select a session and show its transcript, wherever the user is. */
  open_session(agent: AgentKind, slot: number): void;
  key(): string;
  /** Bumped when the draft is prefilled, so the composer can refocus. */
  draftSeq: number;
  set_console(open: boolean): void;
  set_agent(agent: AgentKind): void;
  set_draft(text: string): void;
  /** Open the console addressed to an agent about a file or folder. Nothing is sent until the user presses Send. */
  ask(agent: AgentKind, path: string): void;
  /** A contextual action's draft (agents/contextual.ts), after any draft already written; never sent. */
  ask_about(agent: AgentKind, text: string): void;
  conversation(repoId: string): Conversation;
  refresh_availability(): Promise<void>;
  /** `mayEdit`: the user lets this one run edit files. */
  send(agent: AgentKind, prompt: string, continueConversation: boolean, mayEdit?: boolean): Promise<void>;
  stop(runId: number): Promise<void>;
  new_conversation(agent: AgentKind): Promise<void>;
  ingest(e: RunEvent): void;
  ended(e: RunEnded): void;
  /** The user changed a file themselves (source editor). */
  human_edited(path: string): void;
}

export const useAgents = create<AgentsState>((set, get) => ({
  conversations: new Map(),
  version: 0,
  availability: null,
  consoleOpen: false,
  agent: 'claude-code',
  slot: 1,
  group: false,
  set_group: (group) => set({ group }),
  drafts: new Map(),
  unread: new Set(),
  key: () => session_address(useSpectra.getState().repoId ?? '', get().agent, get().slot),
  shown() {
    const surf = surfaces(useSpectra.getState().prefs.operating);
    return get().consoleOpen && surf.overlays && !(surf.navigation && hides_console(useShell.getState().workspace));
  },
  reveal() {
    const spectra = useSpectra.getState();
    if (!surfaces(spectra.prefs.operating).overlays) spectra.set_prefs({ operating: 'workspace' });
    if (hides_console(useShell.getState().workspace)) useShell.getState().go('communication');
  },
  open_session(agent, slot) {
    get().reveal();
    get().select_session(agent, slot);
    set({ group: false });
    get().set_console(true);
  },
  select_session(agent, slot) {
    const unread = new Set(get().unread);
    unread.delete(session_address(useSpectra.getState().repoId ?? '', agent, slot));
    set({ agent, slot, unread });
  },
  draftSeq: 0,
  set_console: (consoleOpen) => {
    if (consoleOpen) get().select_session(get().agent, get().slot);
    set({ consoleOpen });
  },
  set_agent: (agent) => get().select_session(agent, 1),
  set_draft(draft) {
    const drafts = new Map(get().drafts);
    const key = get().key();
    if (draft) drafts.set(key, draft);
    else drafts.delete(key);
    set({ drafts });
  },
  ask(agent, path) {
    const ref = path ? `\`${path}\`` : 'this repository';
    get().set_agent(agent);
    get().set_draft((get().drafts.get(get().key()) ?? '') + `Regarding ${ref}: `);
    get().reveal();
    set((s) => ({ group: false, consoleOpen: true, draftSeq: s.draftSeq + 1 }));
  },
  ask_about(agent, text) {
    get().set_agent(agent);
    const before = (get().drafts.get(get().key()) ?? '').trimEnd();
    get().set_draft(before ? `${before}\n\n${text}` : text);
    // Show the console where the draft can be read.
    get().reveal();
    set((s) => ({ group: false, consoleOpen: true, draftSeq: s.draftSeq + 1 }));
  },
  conversation(repoId) {
    let c = get().conversations.get(repoId);
    if (!c) {
      c = new Conversation();
      get().conversations.set(repoId, c);
    }
    return c;
  },
  async refresh_availability() {
    set({ availability: await bridge.agent_availability().catch(() => []) });
  },
  async send(agent, prompt, continueConversation, mayEdit = false) {
    const repoId = useSpectra.getState().repoId;
    if (!repoId) throw new Error('Open a repository first.');
    const slot = get().slot;
    const key = session_address(repoId, agent, slot);
    if (get().conversation(key).running().length) throw Error('This session is busy');
    const current = current_scope();
    const runId = await providers.dispatch(
      agent,
      repoId,
      slot,
      prompt,
      continueConversation,
      [current.branch, current.head],
      undefined,
      mayEdit,
    );
    const drafts = new Map(get().drafts);
    if (drafts.get(key) === prompt) drafts.delete(key);
    set({ drafts });
    get().conversation(key).prompt(runId, repoId, agent, prompt.trim(), Date.now(), scope_key(current));
    set((s) => ({ version: s.version + 1 }));
  },
  async stop(runId) {
    const ok = await bridge.stop_agent_run(runId).catch(() => false);
    for (const c of get().conversations.values()) {
      const run = c.runs.get(runId);
      if (!run) continue;
      c.note(
        run.agent,
        'system',
        `#${runId} interrupt ${ok ? 'signal sent' : 'unconfirmed'}. Check process state and working tree.`,
      );
    }
    refresh_relay();
  },
  async new_conversation(agent) {
    const repoId = useSpectra.getState().repoId;
    if (!repoId) return;
    const slot = get().slot;
    const key = session_address(repoId, agent, slot);
    await bridge.new_agent_conversation(repoId, agent, slot);
    // The new conversation has not been anywhere yet.
    get().conversation(key).place = null;
    get().conversation(key).note(agent, 'system', `New ${AGENT_NAME[agent]} conversation.`);
    set((s) => ({ version: s.version + 1 }));
  },
  ingest(e) {
    if (!e.slot) return;
    const key = session_address(e.repoId, e.event.agent, e.slot);
    if (!get().shown() || get().key() !== key) set({ unread: new Set(get().unread).add(key) });
    const conversation = get().conversation(key);
    const effects = conversation.apply(e);
    if (
      e.relPath &&
      e.event.kind.type === 'fileTouched' &&
      ['write', 'create', 'edit', 'delete'].includes(e.event.kind.op)
    ) {
      useGenesis
        .getState()
        .touched(e.repoId, e.relPath, `${AGENT_NAME[e.event.agent]} · ${participant(e.event.agent, e.slot)}`);
      const others = overlapping_edits(get().conversations, e.repoId, key, e.relPath, e.event.receivedAt);
      if (get_draft(draft_key(e.repoId, e.relPath))) others.push('unsaved human draft');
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
      if (fx.activity === 'error')
        diagnostics.agent_failed(e.repoId, fx.path, e.event.agent, e.runId, fx.tool ?? 'A tool');
      else if (fx.activity === 'resolved' && fx.tool && fx.failedRun !== undefined)
        diagnostics.agent_resolved(e.repoId, fx.path, e.event.agent, fx.tool, fx.failedRun);
    }
    // Visual effects only for the repository on screen.
    if (spectra.repoId === e.repoId && spectra.model) {
      for (const fx of effects) {
        if (fx.activity === 'error' || fx.activity === 'resolved') continue;
        spectra.record_activity(fx.path, fx.activity, fx.actor);
        // The agent's core goes there itself (render/cores); a comet would be a second sphere for the same event.
      }
    }
    set((s) => ({ version: s.version + 1 }));
  },
  ended(e) {
    if (!e.slot) return;
    const key = session_address(e.repoId, e.agent, e.slot);
    if (!get().shown() || get().key() !== key) set({ unread: new Set(get().unread).add(key) });
    get().conversation(key).end(e, e.stopped === true);
    if (useSpectra.getState().repoId === e.repoId) refresh_guardian();
    set((s) => ({ version: s.version + 1 }));
    // "Completed" is said for a while; then the session is idle.
    if (e.ok) setTimeout(() => set((s) => ({ version: s.version + 1 })), COMPLETED_MS + 50);
  },
  human_edited(path) {
    const spectra = useSpectra.getState();
    if (!spectra.repoId || !spectra.model) return;
    spectra.record_activity(path, 'touch', 'human');
    useGenesis.getState().touched(spectra.repoId, path, 'You, saved in Spectra');
    const target = spectra.model.byPath.get(path);
    if (target !== undefined && !spectra.prefs.reducedMotion)
      comets.push({ actor: 'human', target, path, at: performance.now() / 1000 });
    const human = spectra.repoId + '/human';
    const others = overlapping_edits(get().conversations, spectra.repoId, human, path, Date.now());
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

/** A conversation turn Spectra started natively (see agents/talks.ts). */
function turn_started(t: TurnStarted) {
  run_started(t.repoId, t.agent, t.slot, t.runId, t.prompt, `Relay · conversation ${t.talk}`);
}

/** A run Spectra started natively (Relay conversation, assignment) joins its session's transcript. */
export function run_started(repoId: string, agent: AgentKind, slot: number, runId: number, prompt: string, via: string) {
  const store = useAgents.getState();
  let workspace: string | undefined;
  try {
    const current = current_scope();
    if (current.repo === repoId) workspace = scope_key(current);
  } catch {
    workspace = undefined;
  }
  store.conversation(session_address(repoId, agent, slot)).prompt(runId, repoId, agent, prompt, Date.now(), workspace, via);
  useAgents.setState((s) => ({ version: s.version + 1 }));
}

/** Connect the bridge's run events to the store (call once). */
export function connect_agent_events(): () => void {
  const { ingest, ended } = useAgents.getState();
  const off = bridge.on_agent_events(ingest, ended);
  let live = true;
  let off_turns: (() => void) | undefined;
  if (bridge.canRunAgents)
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<TurnStarted>('relay-turn', (e) => turn_started(e.payload)))
      .then((unlisten) => (live ? (off_turns = unlisten) : unlisten()))
      .catch(() => undefined);
  return () => {
    live = false;
    off();
    off_turns?.();
  };
}

export function current_scope() {
  const { repoId, model } = useSpectra.getState();
  if (!repoId || !model) throw Error('Open a repository');
  const { root, branch, head } = model.scene.repo;
  return { repo: repoId, root, branch, head };
}
export function refresh_relay() {
  useAgents.setState((s) => ({ version: s.version + 1 }));
  persist_relay();
}

const checking = new WeakSet<Assignment>();

export async function decide(a: Assignment, approve: boolean) {
  // A second click while Guardian is answering cannot override the first decision.
  // Deny and emergency revocation remain available during the check.
  if (approve && checking.has(a)) return;
  const store = useAgents.getState();
  const [source, target] = endpoints(a);
  delete a.failure;
  let completed: number[] | null = null;
  if (approve && bridge.canRunAgents) {
    checking.add(a);
    try {
      completed = await require_room(a.repo);
    } finally {
      checking.delete(a);
    }
    if (a.status === 'denied') return;
  }
  try {
    relay.decide(a, approve, current_scope(), Date.now(), completed);
  } catch (error) {
    if (a.status === 'expired' || a.status === 'blocked') a.failure = String(error);
    refresh_relay();
    throw error;
  }
  try {
    if (!approve) return;
    const origin = store.conversation(source);
    const destination = store.conversation(target);
    if (
      !origin.entries.some((e) => e.id === a.message.id && e.text === a.message.text && e.runId === a.message.runId) ||
      origin.runs.get(a.message.runId!)?.workspace !== scope_key(a) ||
      !can_relay(origin.runs, a.message.runId) ||
      destination.runs.size ||
      store.drafts.get(target) ||
      relay.records.some(
        (r) => r.run !== undefined && store.conversation(endpoints(r)[1]).runs.get(r.run)?.status === 'running',
      )
    )
      throw Error('Check source completion, active assignments and unused destination.');
    refresh_relay();
    const run = await providers.dispatch(a.target, a.repo, a.destination, a.prompt, false, [a.branch, a.head], a.message.runId!);
    relay.started(a, run);
    destination.prompt(run, a.repo, a.target, a.prompt, Date.now(), scope_key(a));
  } catch (error) {
    if (a.status === 'submitted') {
      a.status = 'blocked';
      a.failure = String(error);
    }
    throw error;
  } finally {
    refresh_relay();
  }
}
