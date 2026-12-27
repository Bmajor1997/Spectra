import type { AgentKind, RunEnded, RunEvent } from '../bridge/types';
import type { ActivityKind, Actor } from '../scene/activity';

/**
 * Unified agent communication: one transcript per repository that interleaves
 * the user's prompts with what each agent reported doing. Everything here is
 * derived from real run events; nothing is invented.
 */
export type Speaker = 'human' | AgentKind;

export interface Entry {
  id: number;
  at: number;
  speaker: Speaker;
  runId: number | null;
  kind: 'prompt' | 'message' | 'tool' | 'file' | 'command' | 'result' | 'error' | 'system';
  text: string;
  /** Repository-relative path, for entries that can be shown in space. */
  path?: string;
  /** Who actually sent a prompt when it was not the developer (a Relay conversation turn). */
  via?: string;
  ok?: boolean;
}

export interface RunInfo {
  runId: number;
  repoId: string;
  agent: AgentKind;
  /** `incomplete`: it ended without an error, but its CLI refused some of what it tried. */
  status: 'running' | 'done' | 'incomplete' | 'failed' | 'stopped';
  startedAt: number;
  endedAt?: number;
  workspace?: string;
}

/** Effects the visualization should apply for an event. */
export interface Effect {
  path: string;
  activity: ActivityKind;
  actor: Actor;
  /** The tool whose result this reports (errors and resolutions). */
  tool?: string;
  failedRun?: number;
}

export const actor_of = (agent: AgentKind): Actor => (agent === 'claude-code' ? 'claude' : 'codex');
export const AGENT_NAME: Record<AgentKind, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

/** Whether a run ended with its answer, so that the answer can be passed on. */
export const has_answered = (run: Pick<RunInfo, 'status'> | undefined) =>
  run?.status === 'done' || run?.status === 'incomplete';

/** Guardian forgets a session's answer when its next run starts, so only the newest run's answer can be passed on. */
export const can_relay = (runs: ReadonlyMap<number, Pick<RunInfo, 'status'>>, runId: number | null) =>
  runId !== null && has_answered(runs.get(runId)) && runId === Math.max(...runs.keys());

export const MAX_ENTRIES = 600;
const MAX_EARLY = 32;

export class Conversation {
  entries: Entry[] = [];
  runs = new Map<number, RunInfo>();
  /** The file the agent was last observed at: where its sphere rests in the 3D view. */
  place: string | null = null;
  /** What the running agent asked permission for, until it goes on. */
  asking: string | null = null;
  private seq = 0;
  /** tool_use id → file it targets, so a failed edit marks that file. */
  private toolFiles = new Map<string, string>();
  /** tool_use id → its file lines, inside the repository or not. */
  private toolLines = new Map<string, Pick<Entry, 'ok'>[]>();
  private failedTools = new Map<string, number>();
  /** run → its most recent tool_use id. */
  private pendingTool = new Map<number, string>();
  /**
   * Ends that arrived before `prompt` registered their run (an agent that
   * fails at once can exit before the start call returns).
   */
  private early = new Map<number, { e: RunEnded; stopped: boolean }>();
  /** Lines of runs whose prompt is not recorded yet (a fast CLI can answer before the start call returns). */
  private waiting = new Map<number, Omit<Entry, 'id'>[]>();

  /** Entries let go to stay within MAX_ENTRIES, so the log can say that it does not start at the beginning. */
  dropped = 0;

  private push(e: Omit<Entry, 'id'>) {
    // The same object, not a copy: a file line is marked when its tool call turns out to have failed.
    this.entries.push(Object.assign(e, { id: ++this.seq }));
    while (this.entries.length > MAX_ENTRIES) {
      // The oldest agent output goes first; what the people asked stays, unless the log is nothing else.
      const i = this.entries.findIndex((x) => x.kind !== 'prompt');
      this.entries.splice(Math.max(0, i), 1);
      this.dropped++;
    }
  }

  prompt(
    runId: number,
    repoId: string,
    agent: AgentKind,
    text: string,
    at = Date.now(),
    workspace?: string,
    via?: string,
  ) {
    this.runs.set(runId, { runId, repoId, agent, status: 'running', startedAt: at, workspace });
    this.push({ at, speaker: 'human', runId, kind: 'prompt', text, ...(via ? { via } : {}) });
    // The run's own lines follow its prompt, even when they arrived first.
    for (const e of this.waiting.get(runId) ?? []) this.push(e);
    this.waiting.delete(runId);
    const ended = this.early.get(runId);
    if (ended) {
      this.early.delete(runId);
      this.end(ended.e, ended.stopped);
    }
  }

  /** A local event that is not an agent's (e.g. the user saved a file). */
  note(speaker: Speaker, kind: Entry['kind'], text: string, path?: string, at = Date.now()) {
    this.push({ at, speaker, runId: null, kind, text, path });
  }

  /** Apply one run event; returns the visual effects it implies. */
  apply(ev: RunEvent): Effect[] {
    const { event, runId, relPath } = ev;
    const speaker = event.agent;
    const actor = actor_of(event.agent);
    const at = event.receivedAt;
    const k = event.kind;
    const fx: Effect[] = [];
    const known = this.runs.has(runId);
    const add = (e: Omit<Entry, 'id'>): void => (known ? this.push(e) : this.wait(runId, e));
    // Any later report means that it no longer waits.
    this.asking = k.type === 'permissionRequested' ? k.summary : null;
    switch (k.type) {
      case 'agentMessage':
        add({ at, speaker, runId, kind: 'message', text: k.text });
        break;
      case 'fileTouched': {
        const shown = relPath ?? k.path;
        const line: Omit<Entry, 'id'> = { at, speaker, runId, kind: 'file', text: `${k.op} ${shown}`, path: relPath ?? undefined };
        add(line);
        const call = this.pendingTool.get(runId);
        if (call) this.toolLines.set(call, [...(this.toolLines.get(call) ?? []), line]);
        if (relPath) {
          this.place = relPath;
          fx.push({ path: relPath, activity: 'touch', actor });
          // The file belongs to the run's most recent tool call.
          if (call) this.toolFiles.set(call, relPath);
        }
        break;
      }
      case 'toolStarted':
        if (k.toolUseId) this.pendingTool.set(runId, k.toolUseId);
        add({ at, speaker, runId, kind: 'tool', text: k.tool });
        break;
      case 'toolCompleted': {
        const path = k.toolUseId ? this.toolFiles.get(k.toolUseId) : undefined;
        if (k.toolUseId) {
          this.toolFiles.delete(k.toolUseId);
          // Said when the call began: it was refused or failed, so the file is as it was.
          if (!k.ok) for (const line of this.toolLines.get(k.toolUseId) ?? []) line.ok = false;
          this.toolLines.delete(k.toolUseId);
          // A file reported later is not this call's.
          if (this.pendingTool.get(runId) === k.toolUseId) this.pendingTool.delete(runId);
        }
        const operation = JSON.stringify([speaker, event.sessionId, path, k.tool]);
        if (!k.ok) {
          if (path) this.failedTools.set(operation, runId);
          add({ at, speaker, runId, kind: 'error', text: `${k.tool} failed`, path, ok: false });
          if (path) fx.push({ path, activity: 'error', actor, tool: k.tool });
        } else if (path && this.failedTools.has(operation)) {
          fx.push({ path, activity: 'resolved', actor, tool: k.tool, failedRun: this.failedTools.get(operation) });
          this.failedTools.delete(operation);
        }
        break;
      }
      case 'commandStarted':
        add({ at, speaker, runId, kind: 'command', text: k.command });
        break;
      case 'commandCompleted':
        add({ at, speaker, runId, kind: 'command', text: `${k.command} → exit ${k.exitCode ?? '?'}`, ok: k.exitCode === 0 });
        break;
      case 'turnCompleted':
        add({ at, speaker, runId, kind: 'result', text: 'Turn complete.', ok: true });
        break;
      case 'turnFailed':
        add({ at, speaker, runId, kind: 'error', text: k.message, ok: false });
        break;
      case 'error':
        add({ at, speaker, runId, kind: 'error', text: k.message, ok: false });
        break;
      case 'permissionRequested':
        add({ at, speaker, runId, kind: 'system', text: `Permission needed: ${k.summary}` });
        break;
      case 'permissionDenied':
        add({ at, speaker, runId, kind: 'system', text: `${k.tool} was not permitted by your ${AGENT_NAME[speaker]} settings.` });
        break;
      case 'sessionStarted':
        add({ at, speaker, runId, kind: 'system', text: `${AGENT_NAME[speaker]} session started${k.model ? ` (${k.model})` : ''}.` });
        break;
      default:
        break;
    }
    return fx;
  }

  private wait(runId: number, e: Omit<Entry, 'id'>) {
    const lines = this.waiting.get(runId) ?? [];
    if (!lines.length) {
      this.waiting.set(runId, lines);
      if (this.waiting.size > MAX_EARLY) this.waiting.delete(this.waiting.keys().next().value as number);
    }
    if (lines.length < MAX_ENTRIES) lines.push(e);
  }

  end(e: RunEnded, stopped = false) {
    const run = this.runs.get(e.runId);
    if (!run) {
      this.early.set(e.runId, { e, stopped });
      if (this.early.size > MAX_EARLY) this.early.delete(this.early.keys().next().value as number);
      return;
    }
    if (run.status !== 'running') return;
    run.endedAt = Date.now();
    this.asking = null;
    run.status = stopped ? 'stopped' : !e.ok ? 'failed' : e.refused ? 'incomplete' : 'done';
    this.push({at:run.endedAt,speaker:e.agent,kind:'system',runId:e.runId,text:`CLI #${e.runId} · ${run.status}. Verify changes separately.`});
    if (run.status === 'incomplete')
      this.push({
        at: run.endedAt,
        speaker: e.agent,
        runId: e.runId,
        kind: 'error',
        ok: false,
        text: `${AGENT_NAME[e.agent]} was refused some of what it tried, so the work may be missing. To let it change files, tick “May edit files” and send again. Commands need an allow rule in its own settings.`,
      });
    if (!e.ok && e.detail) this.push({ at: Date.now(), speaker: e.agent, runId: e.runId, kind: 'error', text: e.detail, ok: false });
  }

  running(): RunInfo[] {
    return [...this.runs.values()].filter((r) => r.status === 'running');
  }
}
