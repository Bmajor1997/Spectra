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
  /** The CLI refused some of what the agent tried, though it ended without an error. */
  refused?: boolean;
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
  /** A security scanner's finding (SARIF or npm audit report). */
  security?: boolean;
  /** How serious a security finding is, as its scanner says. */
  risk?: 'low' | 'moderate' | 'high' | 'critical';
  /** What else its scanner says: an explanation, how to deal with it, and its page (`https` only). */
  advice?: { about?: string; help?: string; link?: string };
}

/** Mirrors `spectra_core::findings::Scan`: what a scan command last reported and is still open. */
export interface Scan {
  command: string;
  tool: string;
  atMs: number;
  /** `noted`: the text its opening has in the timeline, when that is not today's message. */
  findings: (Diagnostic & { sinceMs: number; noted?: string })[];
  /** The report was cut off or the scanner failed: there may be more. */
  incomplete?: boolean;
  /** Results that name no file of this repository. */
  unplaced?: number;
  /** The least serious ones past the most that are kept. */
  leftOut?: number;
}

/** What scans last reported. `error`: the saved ones could not be read, so there may be more than `scans` has. */
export interface KnownFindings {
  scans: Scan[];
  error: string | null;
  /** Findings were lost with a damaged file. Said until `accept_lost_findings`. */
  lost: boolean;
}

/** Mirrors `ci::CiReport` (the `ci_failures` command): GitHub CI for HEAD. */
interface CiJob {
  location: Diagnostic | null;
  id: number;
  name: string;
  conclusion: string;
  /** A github.com link, or empty. */
  url: string;
  actions: boolean;
  step: string | null;
  tail: string[];
  logUnavailable: string | null;
  located: number;
  unplaced: number;
}
export interface CiEntry {
  id: number;
  suite: number | null;
  provider: string;
  name: string;
  status: string;
  conclusion: string;
  actions: boolean;
  url: string;
  started: string;
  finished: string;
  reason: string;
}

export interface CiReport {
  localSha: string;
  branch: string;
  incomplete: boolean;
  canPoll: boolean;
  pull: { number: number; branch: string; sha: string } | null;
  /** Other open pull requests to choose from. */
  pulls: { number: number; branch: string; sha: string }[];
  entries: CiEntry[];
  workflows: {
    id: number; name: string; check_suite_id: number; head_sha: string; run_number: number;
    status: string; conclusion: string | null;
  }[];
  repo: string;
  sha: string;
  changedSince: boolean;
  total: number;
  passed: number;
  pending: number;
  other: number;
  jobs: CiJob[];
  skipped: number;
  diagnostics: Diagnostic[];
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
  /** Set when the output was a security scanner's report. */
  scanner?: { tool: string; findings: number; unplaced: number } | null;
}

/** One saved transcript line (what the console displayed; never model reasoning). */
export interface HistoryRecord {
  at: number;
  speaker: 'human' | AgentKind;
  kind: 'prompt' | 'message' | 'tool' | 'file' | 'command' | 'result' | 'error' | 'system';
  text: string;
  path?: string;
  ok?: boolean;
  runId?: number;
  /** Who really sent a prompt the user did not type, such as a Relay conversation. */
  via?: string;
  /** The text was replaced because it looked like a credential. */
  withheld?: boolean;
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

/** Files changed on disk in the watched repository (desktop only). */
export interface RepositoryChanged {
  repoId: string;
  /** Repository-relative paths, sorted, at most 64. */
  paths: string[];
  /** Changed paths beyond the listed ones. */
  more: number;
  /** Branch, index or refs changed. */
  git: boolean;
  /** The watch ended unexpectedly; no further changes are reported. */
  stopped?: boolean;
}

export interface AgentAvailability {
  agent: AgentKind;
  found: boolean;
  version: string | null;
}

/** What Spectra can tell about an agent CLI without running it or reading its credentials. */
export interface AgentConnection {
  agent: AgentKind;
  found: boolean;
  /** Where it was found on PATH, with the home folder shortened to `~`. */
  location: string | null;
  /** Read from the install layout only; null when it could not be determined. */
  version: string | null;
  versionSource: 'npm package' | 'install folder' | null;
  /** Whether Guardian's offline profile would accept this executable. */
  offlineReady: boolean;
  offlineReason: string;
}

/** How Spectra knows a timeline entry: it did or saw it, an agent said so, or it was confirmed independently. */
export type TimelineSource = 'observed' | 'reported' | 'verified';

export interface TimelineEntry {
  atMs: number;
  category: string;
  event: string;
  outcome: string;
  severity: string;
  actor: string;
  source: TimelineSource;
  summary: string;
  path?: string;
  run?: number;
}

export interface TimelineRead {
  /** Oldest first. */
  entries: TimelineEntry[];
  skipped: number;
  truncated: boolean;
  error: string | null;
  /** Git's commits, which are read with it, could not be read. */
  commitsError?: string | null;
}

export interface AgentConnections {
  agents: AgentConnection[];
  /** Guardian's offline profile exists on this computer (Linux with bubblewrap). */
  offlineAvailable: boolean;
  os: string;
}

/** Where Spectra's observation hooks go (observe.rs). */
export type ObserveTarget = 'claude-user' | 'claude-project' | 'codex-user';

export interface ObserveTargetState {
  target: ObserveTarget;
  agent: AgentKind;
  /** The settings file, with the home folder shortened to `~`. */
  path: string;
  state: 'absent' | 'installed' | 'outdated' | 'unreadable';
  detail: string | null;
}

/** The exact change installing or removing the hooks would make. */
export interface ObservePlan {
  target: ObserveTarget;
  path: string;
  install: boolean;
  before: string;
  after: string;
  fingerprint: string;
  changes: boolean;
  /** Spectra hook entries before and after the change. */
  oursBefore: number;
  oursAfter: number;
  /** The rest of the file is rewritten with standard indentation. */
  reformatted: boolean;
}

/** A session started outside Spectra, as its hooks reported it. */
interface ObservedSession {
  agent: AgentKind;
  sessionId: string;
  repoId: string | null;
  firstAt: number;
  lastAt: number;
  state: 'idle' | 'working' | 'waiting' | 'ended';
  last: string;
  tools: number;
  files: number;
}

export interface ObserveStatus {
  listening: boolean;
  sessions: ObservedSession[];
  refused: number;
}

/** One event from an observed session (no prompts, inputs or output). */
export interface ObservedEvent {
  agent: AgentKind;
  sessionId: string;
  repoId: string | null;
  kind: string;
  relPath: string | null;
  op: FileOp | null;
  at: number;
}

/** Transport-independent access to the native core. */
export interface SpectraBridge {
  readonly kind: 'tauri' | 'dev' | 'web';
  /** Whether a native folder picker is available. */
  readonly canPick: boolean;
  open_initial(): Promise<OpenedRepository | null>;
  pick_repository(): Promise<OpenedRepository | null>;
  list_library(): Promise<LibraryItem[]>;
  open_library(key: string): Promise<OpenedRepository>;
  set_favorite(key: string, favorite: boolean): Promise<void>;
  /** Remove from Spectra's list; the folder itself is never touched. */
  forget(key: string): Promise<void>;
  /** Open another git worktree of an open repository. */
  open_worktree(repoId: string, path: string): Promise<OpenedRepository>;
  rescan(repoId: string): Promise<Scene>;
  read_source(repoId: string, path: string): Promise<SourceFile>;
  /** Whether saving edits is possible in this build (desktop only). */
  readonly canWrite: boolean;
  /** Save an edit; rejected if the file changed since `expectedVersion`. */
  write_source(repoId: string, path: string, text: string, expectedVersion: string): Promise<SourceFile>;
  source_version(repoId: string, path: string): Promise<string>;
  /** Whether agent runs are possible in this build (desktop only). */
  readonly canRunAgents: boolean;
  agent_availability(): Promise<AgentAvailability[]>;
  /** Installation, version and isolation readiness per CLI; null without the desktop runtime. */
  agent_connections(): Promise<AgentConnections | null>;
  /** Sessions started outside Spectra; null without the desktop runtime. */
  observe_status(): Promise<ObserveStatus | null>;
  observe_targets(repoId: string): Promise<ObserveTargetState[]>;
  observe_plan(repoId: string, target: ObserveTarget, install: boolean): Promise<ObservePlan>;
  /** Write a reviewed change; Guardian asks first. */
  observe_apply(
    repoId: string,
    target: ObserveTarget,
    install: boolean,
    fingerprint: string,
  ): Promise<ObserveTargetState>;
  on_observed(on_event: (e: ObservedEvent) => void): () => void;
  /** Start watching for Editor Genesis; null without the desktop runtime. */
  genesis_watch(repoId: string): Promise<GenesisOverview | null>;
  /** A kept version's text; null once dropped. */
  genesis_version(repoId: string, id: number): Promise<string | null>;
  /** A file's text in the last commit; null when untracked, binary or too large. */
  genesis_committed(repoId: string, path: string): Promise<string | null>;
  /** Delete the repository's saved and in-memory Editor Genesis history, after a native confirmation. */
  genesis_clear(repoId: string): Promise<void>;
  on_genesis(on_batch: (b: GenesisBatch) => void): () => void;
  /** The repository's persistent activity timeline; null without the desktop runtime. */
  timeline(repoId: string): Promise<TimelineRead | null>;
  /** Delete the repository's timeline after a native confirmation; resolves to whether it was deleted. */
  clear_timeline(repoId: string): Promise<boolean>;
  /** Start an agent run with the user's prompt; resolves to the run id. */
  start_agent_run(
    repoId: string,
    agent: AgentKind,
    prompt: string,
    continueConversation: boolean,
    slot: number,
    revision?: [string | null, string | null],
    relayFrom?: number,
    /** The user lets this one run edit files; Guardian's window says so. Never set for a handoff. */
    mayEdit?: boolean,
  ): Promise<number>;
  stop_agent_run(runId: number): Promise<boolean>;
  new_agent_conversation(repoId: string, agent: AgentKind, slot: number): Promise<void>;
  /** Subscribe to run events; returns an unsubscribe function. */
  on_agent_events(on_event: (e: RunEvent) => void, on_ended: (e: RunEnded) => void): () => void;
  /** Whether verification checks can run (desktop only). */
  readonly canRunChecks: boolean;
  /** Run a command the user typed in the repository root; resolves to the run id. */
  run_check(repoId: string, command: string): Promise<number>;
  /** Open security findings, from this launch and earlier ones; null without the desktop app. */
  read_findings(repoId: string): Promise<KnownFindings | null>;
  /** The scans whose findings were lost have been run again. */
  accept_lost_findings(repoId: string): Promise<void>;
  stop_check(runId: number): Promise<boolean>;
  on_check_ended(on_ended: (e: CheckEnded) => void): () => void;
  /** Whether conversation history can be kept on this device (desktop only). */
  readonly canSaveHistory: boolean;
  /** Saved conversations of a repository, keyed by conversation address. */
  load_history(repoId: string): Promise<Record<string, HistoryRecord[]>>;
  /** Replace one conversation's saved lines. */
  save_history(repoId: string, key: string, records: HistoryRecord[]): Promise<void>;
  /** Delete a repository's saved history after a native confirmation; rejects when cancelled. */
  clear_history(repoId: string): Promise<void>;
  /** Whether notifications can be kept on this device (desktop only). */
  readonly canSaveNotices: boolean;
  /** Notifications saved by earlier launches, newest first. */
  load_notices(): Promise<SavedNotice[]>;
  /** Replace the saved notifications. */
  save_notices(notices: SavedNotice[]): Promise<void>;
  /** Delete the saved notifications after a native confirmation; rejects when cancelled. */
  clear_notices(): Promise<void>;
  /** Whether Relay decisions can be kept on this device (desktop only). */
  readonly canSaveRelayLog: boolean;
  /** Saved Relay decisions of a repository, newest first. */
  load_relay_log(repoId: string): Promise<RelayLogEntry[]>;
  /** Add or update decided Relay requests by id. */
  record_relay_log(repoId: string, entries: RelayLogEntry[]): Promise<void>;
  /** Delete a repository's saved Relay decisions after a native confirmation; rejects when cancelled. */
  clear_relay_log(repoId: string): Promise<void>;
  /**
   * Run `save` when the main window is asked to close; the close waits for it
   * (a few seconds at most). Use `before_close` in state/closing.ts, which runs
   * every registered save before answering.
   */
  on_closing(save: () => Promise<unknown>): () => void;
  /** Whether file changes on disk are watched (desktop only). */
  readonly canWatch: boolean;
  /** Watch this repository instead of the previous one (null stops); false if the OS watcher failed. */
  watch_repository(repoId: string | null): Promise<boolean>;
  on_repository_changed(on_changed: (e: RepositoryChanged) => void): () => void;
  /** Tell the desktop app how many files have unsaved editor edits, so quitting, closing or updating asks first (a no-op elsewhere). */
  report_unsaved(files: number): Promise<void>;
  /** Show an operating-system notification while Spectra is in the background; resolves to whether one was shown. */
  notify_desktop(title: string, body?: string): Promise<boolean>;
  /** Resize the window to or from the compact monitor (desktop only; a no-op elsewhere). */
  set_compact_window(compact: boolean, alwaysOnTop: boolean): Promise<void>;
  /** What the main window's close and minimize buttons do; null outside the desktop app. */
  window_behavior(): Promise<WindowBehavior | null>;
  set_window_behavior(choice: Pick<WindowBehavior, 'onClose' | 'onMinimize'>): Promise<WindowBehavior>;
  /** Whether this build can update itself (desktop only; `null` elsewhere). */
  update_info(): Promise<UpdateInfo | null>;
  /** Ask the update server for a newer version; nothing is downloaded. */
  check_update(): Promise<AvailableUpdate | null>;
  /** Download, verify and install the update found, after a native confirmation; then restart. */
  install_update(): Promise<void>;
}

export interface WindowBehavior {
  onClose: 'quit' | 'tray';
  onMinimize: 'taskbar' | 'tray';
  /** Whether Spectra's tray icon exists; tray choices are offered only then. */
  trayAvailable: boolean;
  trayError: string | null;
}

export interface UpdateInfo {
  configured: boolean;
  current: string;
  /** Where updates come from (host only), when configured. */
  source: string | null;
}

export interface AvailableUpdate {
  version: string;
  /** Plain text from the update server; shown as text, never as markup. */
  notes: string;
  date: string | null;
}

/** A change Editor Genesis saw (spectra_core::genesis::Record). */
export interface GenesisRecord {
  seq: number;
  /** Unix milliseconds. */
  at: number;
  kind: 'created' | 'modified' | 'deleted' | 'renamed';
  path: string;
  from: string | null;
  dir: boolean;
  size: number;
  version: number | null;
  previous: number | null;
  note: string | null;
}

export interface GenesisOverview {
  records: GenesisRecord[];
  watched: number;
  truncated: boolean;
  maxEntries: number;
  intervalMs: number;
  error: string | null;
  /** Records up to this seq were saved by an earlier launch (0: none). */
  restoredThrough: number;
  /** History is saved on this device. */
  saving: boolean;
  /** Why saved history could not be read or saved. */
  savedError: string | null;
}

export interface GenesisBatch {
  repoId: string;
  records: GenesisRecord[];
  /** Entries in the walk that found these records. */
  watched: number;
  truncated: boolean;
}

/** A notification as saved on this device (the notification center's own shape). */
export type SavedNotice = import('../state/notifications').Notice;
