/** Mirrors `spectra_core::scene` (schema 1). */
type NodeKind = 'root' | 'dir' | 'file';
type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface SceneNode {
  id: string;
  parent: number | null;
  name: string;
  path: string;
  kind: NodeKind;
  depth: number;
  size: number;
  files: number;
  descendants: number;
  children: number[];
  pos: [number, number, number];
  change?: ChangeKind;
  changedBelow: number;
  isSymlink: boolean;
}

interface Worktree {
  path: string;
  branch: string | null;
  head: string | null;
  isCurrent: boolean;
}

export interface Scene {
  schema: number;
  repo: {
    name: string;
    root: string;
    isGit: boolean;
    branch: string | null;
    head: string | null;
    worktrees: Worktree[];
  };
  nodes: SceneNode[];
  /** Uncommitted changes without a star (deleted or excluded files). */
  unindexedChanges: { path: string; change: ChangeKind; anchor: number }[];
  stats: {
    dirs: number;
    files: number;
    maxDepth: number;
    changed: number;
    truncated: boolean;
    radius: number;
    indexMs: number;
    layoutMs: number;
  };
}

export interface SourceFile {
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  text: string;
  /** Content fingerprint; saves must name the version they were based on. */
  version: string;
  /** Complete UTF-8 text in a regular file outside .git. */
  editable: boolean;
}

export interface OpenedRepository {
  repoId: string;
  scene: Scene;
}

/** A repository Spectra has opened before (or, in dev, one it may open). */
export interface LibraryItem {
  /** Opaque key; opening goes through the key, never through `path`. */
  key: string;
  name: string;
  /** For display only. */
  path: string;
  favorite: boolean;
  /** Unix seconds; 0 if never opened. */
  lastOpened: number;
  /** False when the folder has been moved or deleted. */
  available: boolean;
}

/** Mirrors `spectra_agents::event` (camelCase, kebab-case enums). */
export type AgentKind = 'claude-code' | 'codex';
type FileOp = 'read' | 'search' | 'create' | 'write' | 'edit' | 'delete';
export type AgentEventKind =
  | { type: 'sessionStarted'; cwd: string | null; model: string | null; source: string | null }
  | { type: 'sessionEnded'; reason: string | null }
  | { type: 'turnStarted' }
  | { type: 'turnCompleted'; lastMessage: string | null }
  | { type: 'turnFailed'; message: string }
  | { type: 'toolStarted'; tool: string; toolUseId: string | null }
  | { type: 'toolCompleted'; tool: string; toolUseId: string | null; ok: boolean }
  | { type: 'fileTouched'; path: string; op: FileOp }
  | { type: 'commandStarted'; command: string }
  | { type: 'commandCompleted'; command: string; exitCode: number | null }
  | { type: 'permissionRequested'; tool: string; summary: string }
  | { type: 'permissionDenied'; tool: string }
  | { type: 'notification'; message: string; notificationType: string | null }
  | { type: 'agentMessage'; text: string }
  | { type: 'error'; message: string };

interface AgentEvent {
  agent: AgentKind;
  sessionId: string;
  provenance: 'verified' | 'filesystem-observed' | 'inferred';
  receivedAt: number;
  kind: AgentEventKind;
}

export interface RunEvent {
  slot?: number;
  runId: number;
  repoId: string;
  event: AgentEvent;
  /** Repository-relative path for file events inside the repository. */
  relPath: string | null;
}

export interface RunEnded {
  stopped?: boolean;
  slot?: number;
  runId: number;
  repoId: string;
  agent: AgentKind;
  ok: boolean;
  detail: string | null;
}

/** Mirrors `spectra_core::diagnostics::Diagnostic`. */
export interface Diagnostic {
  path: string;
  line: number | null;
  column: number | null;
  severity: 'error' | 'warning' | 'note';
  message: string;
  code: string | null;
}

/** Mirrors `checks::CheckEnded` (the `check-ended` event). */
export interface CheckEnded {
  runId: number;
  repoId: string;
  command: string;
  /** null when the process was stopped or timed out. */
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  diagnostics: Diagnostic[];
  output: string;
  outputTruncated: boolean;
  diagnosticsIncomplete?: boolean;
}

/** One saved Relay decision. The quoted agent response and the prompt are never saved. */
export interface RelayLogEntry {
  id: string;
  at: number;
  decided?: number;
  from: AgentKind;
  slot: number;
  target: AgentKind;
  destination: number;
  purpose: string;
  reason: string;
  status: 'denied' | 'expired' | 'submitted' | 'blocked' | 'started';
  failure?: string;
  /** Some text was replaced because it looked like a credential. */
  withheld?: boolean;
}

export interface AgentAvailability {
  agent: AgentKind;
  found: boolean;
  version: string | null;
}

/** Transport-independent access to the native core. */
export interface SpectraBridge {
  readonly kind: 'tauri' | 'dev';
  /** Whether a native folder picker is available. */
  readonly canPick: boolean;
  openInitial(): Promise<OpenedRepository | null>;
  pickRepository(): Promise<OpenedRepository | null>;
  listLibrary(): Promise<LibraryItem[]>;
  openLibrary(key: string): Promise<OpenedRepository>;
  setFavorite(key: string, favorite: boolean): Promise<void>;
  /** Remove from Spectra's list; the folder itself is never touched. */
  forget(key: string): Promise<void>;
  /** Open another git worktree of an open repository. */
  openWorktree(repoId: string, path: string): Promise<OpenedRepository>;
  rescan(repoId: string): Promise<Scene>;
  readSource(repoId: string, path: string): Promise<SourceFile>;
  /** Whether saving edits is possible in this build (desktop only). */
  readonly canWrite: boolean;
  /** Save an edit; rejected if the file changed since `expectedVersion`. */
  writeSource(repoId: string, path: string, text: string, expectedVersion: string): Promise<SourceFile>;
  sourceVersion(repoId: string, path: string): Promise<string>;
  /** Whether agent runs are possible in this build (desktop only). */
  readonly canRunAgents: boolean;
  agentAvailability(): Promise<AgentAvailability[]>;
  /** Start an agent run with the user's prompt; resolves to the run id. */
  startAgentRun(repoId: string, agent: AgentKind, prompt: string, continueConversation: boolean, slot: number, revision?: [string|null,string|null], relayFrom?: number): Promise<number>;
  stopAgentRun(runId: number): Promise<boolean>;
  newAgentConversation(repoId: string, agent: AgentKind, slot: number): Promise<void>;
  /** Subscribe to run events; returns an unsubscribe function. */
  onAgentEvents(onEvent: (e: RunEvent) => void, onEnded: (e: RunEnded) => void): () => void;
  /** Whether verification checks can run (desktop only). */
  readonly canRunChecks: boolean;
  /** Run a command the user typed in the repository root; resolves to the run id. */
  runCheck(repoId: string, command: string): Promise<number>;
  stopCheck(runId: number): Promise<boolean>;
  onCheckEnded(onEnded: (e: CheckEnded) => void): () => void;
  /** Whether Relay decisions can be kept on this device (desktop only). */
  readonly canSaveRelayLog: boolean;
  /** Saved Relay decisions of a repository, newest first. */
  loadRelayLog(repoId: string): Promise<RelayLogEntry[]>;
  /** Add or update decided Relay requests by id. */
  recordRelayLog(repoId: string, entries: RelayLogEntry[]): Promise<void>;
  /** Delete a repository's saved Relay decisions after a native confirmation; rejects when cancelled. */
  clearRelayLog(repoId: string): Promise<void>;
  /**
   * Run `save` when the main window is asked to close; the close waits for it
   * (a few seconds at most). Use `beforeClose` in state/closing.ts, which runs
   * every registered save before answering.
   */
  onClosing(save: () => Promise<unknown>): () => void;
  /** Show an operating-system notification while Spectra is in the background; resolves to whether one was shown. */
  notifyDesktop(title: string, body?: string): Promise<boolean>;
  /** Resize the window to or from the compact monitor (desktop only; a no-op elsewhere). */
  setCompactWindow(compact: boolean, alwaysOnTop: boolean): Promise<void>;
}
