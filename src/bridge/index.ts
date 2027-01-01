import type {
  GenesisBatch,
  GenesisOverview,
  AgentAvailability,
  AgentConnections,
  AgentKind,
  CheckEnded,
  HistoryRecord,
  SavedNotice,
  LibraryItem,
  ObservedEvent,
  ObservePlan,
  ObserveStatus,
  ObserveTarget,
  ObserveTargetState,
  OpenedRepository,
  RelayLogEntry,
  RepositoryChanged,
  RunEnded,
  RunEvent,
  KnownFindings,
  Scene,
  SourceFile,
  SpectraBridge,
  WindowBehavior,
  UpdateInfo,
  AvailableUpdate,
  TimelineRead,
} from './types';

/** Agent runs exist only in the desktop shell. */
abstract class NoAgents {
  readonly canRunAgents: boolean = false;
  readonly canWrite: boolean = false;
  async write_source(): Promise<SourceFile> {
    throw new Error('Saving needs the Spectra desktop app.');
  }
  async source_version(repoId: string, path: string): Promise<string> {
    return (await this.read_source(repoId, path)).version;
  }
  abstract read_source(repoId: string, path: string): Promise<SourceFile>;
  async agent_availability(): Promise<AgentAvailability[]> {
    return [];
  }
  async agent_connections(): Promise<AgentConnections | null> {
    return null;
  }
  async observe_status(): Promise<ObserveStatus | null> {
    return null;
  }
  async observe_targets(): Promise<ObserveTargetState[]> {
    return [];
  }
  observe_plan(): Promise<ObservePlan> {
    return Promise.reject(new Error('Observation needs the desktop app'));
  }
  observe_apply(): Promise<ObserveTargetState> {
    return Promise.reject(new Error('Observation needs the desktop app'));
  }
  on_observed() {
    return () => undefined;
  }
  async genesis_watch(): Promise<GenesisOverview | null> {
    return null;
  }
  async genesis_version(): Promise<string | null> {
    return null;
  }
  async genesis_committed(): Promise<string | null> {
    return null;
  }
  genesis_clear(): Promise<void> {
    return Promise.reject(new Error('Editor Genesis needs the desktop app'));
  }
  on_genesis() {
    return () => undefined;
  }
  async timeline(): Promise<TimelineRead | null> {
    return null;
  }
  async clear_timeline() {
    return false;
  }
  async start_agent_run(): Promise<number> {
    throw new Error('Agent runs need the Spectra desktop app.');
  }
  async stop_agent_run() {
    return false;
  }
  async new_agent_conversation() {}
  on_agent_events() {
    return () => {};
  }
  readonly canRunChecks: boolean = false;
  async run_check(): Promise<number> {
    throw new Error('Checks need the Spectra desktop app.');
  }
  async stop_check() {
    return false;
  }
  async read_findings(): Promise<KnownFindings | null> {
    return null;
  }
  async accept_lost_findings() {}
  async notify_desktop() {
    return false;
  }
  async report_unsaved() {}
  on_check_ended() {
    return () => {};
  }
  async set_compact_window() {}
  async window_behavior() {
    return null;
  }
  async set_window_behavior(): Promise<WindowBehavior> {
    throw new Error('Window behavior needs the Spectra desktop app.');
  }
  async update_info() {
    return null;
  }
  async check_update(): Promise<AvailableUpdate | null> {
    throw new Error('Updates need the Spectra desktop app.');
  }
  async install_update() {
    throw new Error('Updates need the Spectra desktop app.');
  }
  readonly canSaveHistory: boolean = false;
  async load_history(): Promise<Record<string, HistoryRecord[]>> {
    return {};
  }
  async save_history() {}
  async clear_history() {
    throw new Error('Saved history needs the Spectra desktop app.');
  }
  readonly canSaveNotices: boolean = false;
  async load_notices(): Promise<SavedNotice[]> {
    return [];
  }
  async save_notices() {}
  async clear_notices() {}
  readonly canSaveRelayLog: boolean = false;
  async load_relay_log(): Promise<RelayLogEntry[]> {
    return [];
  }
  async record_relay_log() {}
  async clear_relay_log() {
    throw new Error('Saved Relay history needs the Spectra desktop app.');
  }
  on_closing() {
    return () => {};
  }
  readonly canWatch: boolean = false;
  async watch_repository() {
    return false;
  }
  on_repository_changed() {
    return () => {};
  }
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

class TauriBridge implements SpectraBridge {
  readonly kind = 'tauri' as const;
  readonly canPick = true;
  private async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(cmd, args);
  }
  private initial: Promise<OpenedRepository | null> | null = null;
  /**
   * The shell hands out the launch repository once (`initial_repository`
   * consumes it), so the request is shared: a replayed mount effect (React
   * StrictMode) gets the same result instead of a second, empty answer.
   */
  open_initial() {
    this.initial ??= this.invoke<OpenedRepository | null>('initial_repository');
    return this.initial;
  }
  pick_repository() {
    return this.invoke<OpenedRepository | null>('pick_repository');
  }
  list_library() {
    return this.invoke<LibraryItem[]>('list_library');
  }
  open_library(key: string) {
    return this.invoke<OpenedRepository>('open_library_repository', { key });
  }
  set_favorite(key: string, favorite: boolean) {
    return this.invoke<void>('set_repository_favorite', { key, favorite });
  }
  forget(key: string) {
    return this.invoke<void>('forget_repository', { key });
  }
  open_worktree(repoId: string, path: string) {
    return this.invoke<OpenedRepository>('open_worktree', { repoId, path });
  }
  rescan(repoId: string) {
    return this.invoke<Scene>('rescan_repository', { repoId });
  }
  read_source(repoId: string, path: string) {
    return this.invoke<SourceFile>('read_source_file', { repoId, path });
  }
  readonly canWrite = true;
  write_source(repoId: string, path: string, text: string, expectedVersion: string) {
    return this.invoke<SourceFile>('write_source_file', { repoId, path, text, expectedVersion });
  }
  source_version(repoId: string, path: string) {
    return this.invoke<string>('source_file_version', { repoId, path });
  }
  readonly canRunAgents = true;
  agent_availability() {
    return this.invoke<AgentAvailability[]>('agent_availability');
  }
  agent_connections() {
    return this.invoke<AgentConnections>('agent_connections');
  }
  observe_status() {
    return this.invoke<ObserveStatus>('observe_status');
  }
  observe_targets(repoId: string) {
    return this.invoke<ObserveTargetState[]>('observe_targets', { repoId });
  }
  observe_plan(repoId: string, target: ObserveTarget, install: boolean) {
    return this.invoke<ObservePlan>('observe_plan', { repoId, target, install });
  }
  observe_apply(repoId: string, target: ObserveTarget, install: boolean, fingerprint: string) {
    return this.invoke<ObserveTargetState>('observe_apply', { repoId, target, install, fingerprint });
  }
  on_observed(on_event: (e: ObservedEvent) => void) {
    return listen_all([['observed-event', on_event]]);
  }
  genesis_watch(repoId: string) {
    return this.invoke<GenesisOverview>('genesis_watch', { repoId });
  }
  genesis_version(repoId: string, id: number) {
    return this.invoke<string | null>('genesis_version', { repoId, id });
  }
  genesis_committed(repoId: string, path: string) {
    return this.invoke<string | null>('genesis_committed', { repoId, path });
  }
  genesis_clear(repoId: string) {
    return this.invoke<void>('genesis_clear', { repoId });
  }
  on_genesis(on_batch: (b: GenesisBatch) => void) {
    return listen_all([['genesis-changes', on_batch]]);
  }
  timeline(repoId: string) {
    return this.invoke<TimelineRead>('timeline_read', { repoId });
  }
  clear_timeline(repoId: string) {
    return this.invoke<boolean>('timeline_clear', { repoId });
  }
  start_agent_run(
    repoId: string,
    agent: AgentKind,
    prompt: string,
    continueConversation: boolean,
    slot: number,
    revision?: [string | null, string | null],
    relayFrom?: number,
    mayEdit?: boolean,
  ) {
    return this.invoke<number>('start_agent_run', {
      repoId,
      agent,
      prompt,
      continueConversation,
      slot,
      revision,
      relayFrom,
      mayEdit,
    });
  }
  stop_agent_run(runId: number) {
    return this.invoke<boolean>('stop_agent_run', { runId });
  }
  new_agent_conversation(repoId: string, agent: AgentKind, slot: number) {
    return this.invoke<void>('new_agent_conversation', { repoId, agent, slot });
  }
  on_agent_events(on_event: (e: RunEvent) => void, on_ended: (e: RunEnded) => void) {
    return listen_all([
      ['agent-event', on_event],
      ['agent-run-ended', on_ended],
    ]);
  }
  readonly canRunChecks = true;
  run_check(repoId: string, command: string) {
    return this.invoke<number>('run_check', { repoId, command });
  }
  read_findings(repoId: string) {
    return this.invoke<KnownFindings>('findings_read', { repoId });
  }
  accept_lost_findings(repoId: string) {
    return this.invoke<void>('findings_accept_loss', { repoId });
  }
  stop_check(runId: number) {
    return this.invoke<boolean>('stop_check', { runId });
  }
  on_check_ended(on_ended: (e: CheckEnded) => void) {
    return listen_all([['check-ended', on_ended]]);
  }
  readonly canSaveHistory = true;
  load_history(repoId: string) {
    return this.invoke<Record<string, HistoryRecord[]>>('conversation_history', { repoId, action: 'load' });
  }
  async save_history(repoId: string, key: string, records: HistoryRecord[]) {
    await this.invoke('conversation_history', { repoId, action: 'save', key, records });
  }
  async clear_history(repoId: string) {
    await this.invoke('conversation_history', { repoId, action: 'clear' });
  }
  readonly canSaveNotices = true;
  load_notices() {
    return this.invoke<SavedNotice[]>('notice_history', { action: 'load' });
  }
  async save_notices(notices: SavedNotice[]) {
    await this.invoke('notice_history', { action: 'save', notices });
  }
  async clear_notices() {
    await this.invoke('notice_history', { action: 'clear' });
  }
  readonly canSaveRelayLog = true;
  load_relay_log(repoId: string) {
    return this.invoke<RelayLogEntry[]>('relay_log', { repoId, action: 'load' });
  }
  async record_relay_log(repoId: string, entries: RelayLogEntry[]) {
    await this.invoke('relay_log', { repoId, action: 'record', entries });
  }
  async clear_relay_log(repoId: string) {
    await this.invoke('relay_log', { repoId, action: 'clear' });
  }
  on_closing(save: () => Promise<unknown>) {
    return listen_all([
      [
        'spectra://closing',
        () =>
          void save()
            .catch(() => {})
            .then(() => this.invoke('ready_to_close')),
      ],
    ]);
  }
  readonly canWatch = true;
  watch_repository(repoId: string | null) {
    return this.invoke<boolean>('watch_repository', { repoId });
  }
  on_repository_changed(on_changed: (e: RepositoryChanged) => void) {
    return listen_all([['repository-changed', on_changed]]);
  }
  notify_desktop(title: string, body?: string) {
    return this.invoke<boolean>('desktop_notify', { title, body: body ?? null });
  }
  report_unsaved(files: number) {
    return this.invoke<void>('set_unsaved', { files });
  }
  set_compact_window(compact: boolean, alwaysOnTop: boolean) {
    return this.invoke<void>('set_compact_window', { compact, alwaysOnTop });
  }
  window_behavior() {
    return this.invoke<WindowBehavior>('get_window_behavior');
  }
  set_window_behavior(behavior: Pick<WindowBehavior, 'onClose' | 'onMinimize'>) {
    return this.invoke<WindowBehavior>('set_window_behavior', { behavior });
  }
  update_info() {
    return this.invoke<UpdateInfo>('update_info');
  }
  check_update() {
    return this.invoke<AvailableUpdate | null>('update_check');
  }
  install_update() {
    return this.invoke<void>('update_install');
  }
}

/** Subscribe to shell events; the returned function unsubscribes, even before `listen` resolves. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function listen_all(handlers: [string, (payload: any) => void][]): () => void {
  let stopped = false;
  const offs: (() => void)[] = [];
  void import('@tauri-apps/api/event').then(async ({ listen }) => {
    for (const [name, fn] of handlers) {
      const off = await listen(name, (e) => fn(e.payload));
      if (stopped) off();
      else offs.push(off);
    }
  });
  return () => {
    stopped = true;
    offs.forEach((f) => f());
  };
}

interface BrowserLibraryState {
  favorites: string[];
  forgotten: string[];
  opened: Record<string, number>;
}

interface BrowserRepository {
  id: string;
  name: string;
  path: string;
}

abstract class BrowserBridge extends NoAgents implements SpectraBridge {
  abstract readonly kind: 'dev' | 'web';
  readonly canPick = false;
  protected abstract repositories(): Promise<BrowserRepository[]>;
  abstract rescan(repoId: string): Promise<Scene>;
  abstract open_worktree(repoId: string, path: string): Promise<OpenedRepository>;

  private storage_key(): string {
    return `spectra.${this.kind}Library.v1`;
  }
  private state(): BrowserLibraryState {
    try {
      return { favorites: [], forgotten: [], opened: {}, ...JSON.parse(localStorage.getItem(this.storage_key()) ?? '{}') };
    } catch {
      return { favorites: [], forgotten: [], opened: {} };
    }
  }
  private save(s: BrowserLibraryState) {
    localStorage.setItem(this.storage_key(), JSON.stringify(s));
  }
  async list_library(): Promise<LibraryItem[]> {
    const s = this.state();
    const repos = await this.repositories();
    return repos
      .filter((r) => !s.forgotten.includes(r.id))
      .map((r) => ({
        key: r.id,
        name: r.name,
        path: r.path,
        favorite: s.favorites.includes(r.id),
        lastOpened: s.opened[r.id] ?? 0,
        available: true,
      }))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.lastOpened - a.lastOpened);
  }
  async open_initial() {
    const repos = await this.repositories();
    const wanted = new URLSearchParams(location.search).get('repo');
    const choice = repos.find((r) => r.name === wanted || r.id === wanted) ?? repos[0];
    return choice ? this.open_library(choice.id) : null;
  }
  async pick_repository() {
    return null;
  }
  async open_library(key: string) {
    const scene = await this.rescan(key);
    const s = this.state();
    s.opened[key] = Math.floor(Date.now() / 1000);
    s.forgotten = s.forgotten.filter((k) => k !== key);
    this.save(s);
    return { repoId: key, scene };
  }
  async set_favorite(key: string, favorite: boolean) {
    const s = this.state();
    s.favorites = s.favorites.filter((k) => k !== key).concat(favorite ? [key] : []);
    this.save(s);
  }
  async forget(key: string) {
    const s = this.state();
    s.forgotten = [...new Set([...s.forgotten, key])];
    this.save(s);
  }
}

/** Development-only bridge backed by the Vite middleware in dev/devBridge.ts. */
class DevBridge extends BrowserBridge {
  readonly kind = 'dev' as const;

  private async get<T>(path: string): Promise<T> {
    const r = await fetch(`/__spectra${path}`);
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return body as T;
  }
  protected repositories() {
    return this.get<BrowserRepository[]>('/repos');
  }
  async open_worktree(): Promise<OpenedRepository> {
    throw new Error(
      'Opening other worktrees needs the desktop app; add the worktree to SPECTRA_DEV_REPOS to browse it here.',
    );
  }
  rescan(repoId: string) {
    return this.get<Scene>(`/scene?repo=${encodeURIComponent(repoId)}`);
  }
  read_source(repoId: string, path: string) {
    return this.get<SourceFile>(`/read?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(path)}`);
  }
}

interface WebsiteSnapshot {
  scene: Scene;
  sources: Record<string, SourceFile>;
}

/** Static, read-only repository published with the website. */
class WebsiteBridge extends BrowserBridge {
  readonly kind = 'web' as const;
  private readonly repository = {
    id: 'spectra',
    name: 'Spectra · public snapshot',
    path: 'github.com/Bmajor1997/Spectra',
  };
  private snapshot: Promise<WebsiteSnapshot> | undefined;

  protected async repositories() {
    return [this.repository];
  }
  private async load_snapshot(): Promise<WebsiteSnapshot> {
    const url = new URL('repository.json', new URL(import.meta.env.BASE_URL, location.href));
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Could not load the Spectra repository snapshot (HTTP ${response.status}).`);
    }
    return await response.json() as WebsiteSnapshot;
  }
  private async get_snapshot(repoId: string) {
    if (repoId !== this.repository.id) throw new Error('Unknown public repository snapshot.');
    this.snapshot ??= this.load_snapshot().catch((error: unknown) => {
      this.snapshot = undefined;
      throw error;
    });
    return await this.snapshot;
  }
  async rescan(repoId: string) {
    return (await this.get_snapshot(repoId)).scene;
  }
  async read_source(repoId: string, path: string) {
    const { sources } = await this.get_snapshot(repoId);
    const source = Object.hasOwn(sources, path) ? sources[path] : undefined;
    if (!source) throw new Error('File is unavailable in the published snapshot.');
    return source;
  }
  async open_worktree(): Promise<OpenedRepository> {
    throw new Error('Opening worktrees needs the Spectra desktop app.');
  }
}

class UnavailableBridge extends NoAgents implements SpectraBridge {
  readonly kind = 'tauri' as const;
  readonly canPick = false;
  private fail(): never {
    throw new Error('Spectra must run inside the desktop shell');
  }
  async open_initial() {
    return null;
  }
  async list_library() {
    return [];
  }
  async pick_repository(): Promise<OpenedRepository | null> {
    return this.fail();
  }
  async open_library(): Promise<OpenedRepository> {
    return this.fail();
  }
  async set_favorite(): Promise<void> {
    return this.fail();
  }
  async forget(): Promise<void> {
    return this.fail();
  }
  async open_worktree(): Promise<OpenedRepository> {
    return this.fail();
  }
  async rescan(): Promise<Scene> {
    return this.fail();
  }
  async read_source(): Promise<SourceFile> {
    return this.fail();
  }
}

export const bridge: SpectraBridge = isTauri
  ? new TauriBridge()
  : import.meta.env.DEV
    ? new DevBridge()
    : import.meta.env.MODE === 'website'
      ? new WebsiteBridge()
      : new UnavailableBridge();

export type * from './types';
