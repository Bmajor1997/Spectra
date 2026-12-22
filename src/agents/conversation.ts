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
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: number;
  endedAt?: number;
  workspace?: string;
}

/** Effects the visualization should apply for an event. */
export interface Effect {
  path: string;
  activity: ActivityKind;
  actor: Actor;
  /** Fly a comet to the star (file activity only). */
  comet: boolean;
  /** The tool whose result this reports (errors and resolutions). */
  tool?: string;
  failedRun?: number;
}

export const actorOf = (agent: AgentKind): Actor => (agent === 'claude-code' ? 'claude' : 'codex');
export const AGENT_NAME: Record<AgentKind, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

export const MAX_ENTRIES = 600;
const MAX_EARLY = 32;

export class Conversation {
  entries: Entry[] = [];
  runs = new Map<number, RunInfo>();
  private seq = 0;
  /** tool_use id → file it targets, so a failed edit marks that file. */
  private toolFiles = new Map<string, string>();
  /** run → its most recent tool_use id. */
  private failedTools = new Map<string, number>();
  private pendingTool = new Map<number, string>();
  /**
   * Ends that arrived before `prompt` registered their run (an agent that
   * fails at once can exit before the start call returns).
   */
  private early = new Map<number, { e: RunEnded; stopped: boolean }>();

  /** Entries let go to stay within MAX_ENTRIES, so the log can say that it does not start at the beginning. */
  dropped = 0;

  private push(e: Omit<Entry, 'id'>) {
    this.entries.push({ ...e, id: ++this.seq });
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
    const actor = actorOf(event.agent);
    const at = event.receivedAt;
    const k = event.kind;
    const fx: Effect[] = [];
    switch (k.type) {
      case 'agentMessage':
        this.push({ at, speaker, runId, kind: 'message', text: k.text });
        break;
      case 'fileTouched': {
        const shown = relPath ?? k.path;
        this.push({ at, speaker, runId, kind: 'file', text: `${k.op} ${shown}`, path: relPath ?? undefined });
        if (relPath) {
          fx.push({ path: relPath, activity: 'touch', actor, comet: true });
          // The file belongs to the run's most recent tool call.
          const tool = this.pendingTool.get(runId);
          if (tool) this.toolFiles.set(tool, relPath);
        }
        break;
      }
      case 'toolStarted':
        if (k.toolUseId) this.pendingTool.set(runId, k.toolUseId);
        this.push({ at, speaker, runId, kind: 'tool', text: k.tool });
        break;
      case 'toolCompleted': {
        const path = k.toolUseId ? this.toolFiles.get(k.toolUseId) : undefined;
        if (k.toolUseId) this.toolFiles.delete(k.toolUseId);
        const operation = JSON.stringify([speaker, event.sessionId, path, k.tool]);
        if (!k.ok) {
          if (path) this.failedTools.set(operation, runId);
          this.push({ at, speaker, runId, kind: 'error', text: `${k.tool} failed`, path, ok: false });
          if (path) fx.push({ path, activity: 'error', actor, comet: false, tool: k.tool });
        } else if (path && this.failedTools.has(operation)) {
          fx.push({ path, activity: 'resolved', actor, comet: false, tool: k.tool, failedRun: this.failedTools.get(operation) });
          this.failedTools.delete(operation);
        }
        break;
      }
      case 'commandStarted':
        this.push({ at, speaker, runId, kind: 'command', text: k.command });
        break;
      case 'commandCompleted':
        this.push({ at, speaker, runId, kind: 'command', text: `${k.command} → exit ${k.exitCode ?? '?'}`, ok: k.exitCode === 0 });
        break;
      case 'turnCompleted':
        this.push({ at, speaker, runId, kind: 'result', text: 'Turn complete.', ok: true });
        break;
      case 'turnFailed':
        this.push({ at, speaker, runId, kind: 'error', text: k.message, ok: false });
        break;
      case 'error':
        this.push({ at, speaker, runId, kind: 'error', text: k.message, ok: false });
        break;
      case 'permissionRequested':
        this.push({ at, speaker, runId, kind: 'system', text: `Permission needed: ${k.summary}` });
        break;
      case 'permissionDenied':
        this.push({ at, speaker, runId, kind: 'system', text: `${k.tool} was not permitted by your ${AGENT_NAME[speaker]} settings.` });
        break;
      case 'sessionStarted':
        this.push({ at, speaker, runId, kind: 'system', text: `${AGENT_NAME[speaker]} session started${k.model ? ` (${k.model})` : ''}.` });
        break;
      default:
        break;
    }
    return fx;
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
    run.status = stopped ? 'stopped' : e.ok ? 'done' : 'failed';
    this.push({at:run.endedAt,speaker:e.agent,kind:'system',runId:e.runId,text:`CLI #${e.runId} · ${run.status}. Verify changes separately.`});
    if (!e.ok && e.detail) this.push({ at: Date.now(), speaker: e.agent, runId: e.runId, kind: 'error', text: e.detail, ok: false });
  }

  running(): RunInfo[] {
    return [...this.runs.values()].filter((r) => r.status === 'running');
  }
}
