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
  async writeSource(): Promise<SourceFile> {
    throw new Error('Saving needs the Spectra desktop app.');
  }
  async sourceVersion(repoId: string, path: string): Promise<string> {
    return (await this.readSource(repoId, path)).version;
  }
  abstract readSource(repoId: string, path: string): Promise<SourceFile>;
  async agentAvailability(): Promise<AgentAvailability[]> {
    return [];
  }
  async agentConnections(): Promise<AgentConnections | null> {
    return null;
  }
  async observeStatus(): Promise<ObserveStatus | null> {
    return null;
  }
  async observeTargets(): Promise<ObserveTargetState[]> {
    return [];
  }
  observePlan(): Promise<ObservePlan> {
    return Promise.reject(new Error('Observation needs the desktop app'));
  }
  observeApply(): Promise<ObserveTargetState> {
    return Promise.reject(new Error('Observation needs the desktop app'));
  }
  onObserved() {
    return () => undefined;
  }
  async genesisWatch(): Promise<GenesisOverview | null> {
    return null;
  }
  async genesisVersion(): Promise<string | null> {
    return null;
  }
  async genesisCommitted(): Promise<string | null> {
    return null;
  }
  genesisClear(): Promise<void> {
    return Promise.reject(new Error('Editor Genesis needs the desktop app'));
  }
  onGenesis() {
    return () => undefined;
  }
  async timeline(): Promise<TimelineRead | null> {
    return null;
  }
  async clearTimeline() {
    return false;
  }
  async startAgentRun(): Promise<number> {
    throw new Error('Agent runs need the Spectra desktop app.');
  }
  async stopAgentRun() {
    return false;
  }
  async newAgentConversation() {}
  onAgentEvents() {
    return () => {};
  }
  readonly canRunChecks: boolean = false;
  async runCheck(): Promise<number> {
    throw new Error('Checks need the Spectra desktop app.');
  }
  async stopCheck() {
    return false;
  }
  async readFindings(): Promise<KnownFindings | null> {
    return null;
  }
  async acceptLostFindings() {}
  async notifyDesktop() {
    return false;
  }
  async reportUnsaved() {}
  onCheckEnded() {
    return () => {};
  }
  async setCompactWindow() {}
  async windowBehavior() {
    return null;
  }
  async setWindowBehavior(): Promise<WindowBehavior> {
    throw new Error('Window behavior needs the Spectra desktop app.');
  }
  async updateInfo() {
    return null;
  }
  async checkUpdate(): Promise<AvailableUpdate | null> {
    throw new Error('Updates need the Spectra desktop app.');
  }
  async installUpdate() {
    throw new Error('Updates need the Spectra desktop app.');
  }
  readonly canSaveHistory: boolean = false;
  async loadHistory(): Promise<Record<string, HistoryRecord[]>> {
    return {};
  }
  async saveHistory() {}
  async clearHistory() {
    throw new Error('Saved history needs the Spectra desktop app.');
  }
  readonly canSaveNotices: boolean = false;
  async loadNotices(): Promise<SavedNotice[]> {
    return [];
  }
  async saveNotices() {}
  async clearNotices() {}
  readonly canSaveRelayLog: boolean = false;
  async loadRelayLog(): Promise<RelayLogEntry[]> {
    return [];
  }
  async recordRelayLog() {}
  async clearRelayLog() {
    throw new Error('Saved Relay history needs the Spectra desktop app.');
  }
  onClosing() {
    return () => {};
  }
  readonly canWatch: boolean = false;
  async watchRepository() {
    return false;
  }
  onRepositoryChanged() {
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
  openInitial() {
    this.initial ??= this.invoke<OpenedRepository | null>('initial_repository');
    return this.initial;
  }
  pickRepository() {
    return this.invoke<OpenedRepository | null>('pick_repository');
  }
  listLibrary() {
    return this.invoke<LibraryItem[]>('list_library');
  }
  openLibrary(key: string) {
    return this.invoke<OpenedRepository>('open_library_repository', { key });
  }
  setFavorite(key: string, favorite: boolean) {
    return this.invoke<void>('set_repository_favorite', { key, favorite });
  }
  forget(key: string) {
    return this.invoke<void>('forget_repository', { key });
  }
  openWorktree(repoId: string, path: string) {
    return this.invoke<OpenedRepository>('open_worktree', { repoId, path });
  }
  rescan(repoId: string) {
    return this.invoke<Scene>('rescan_repository', { repoId });
  }
  readSource(repoId: string, path: string) {
    return this.invoke<SourceFile>('read_source_file', { repoId, path });
  }
  readonly canWrite = true;
  writeSource(repoId: string, path: string, text: string, expectedVersion: string) {
    return this.invoke<SourceFile>('write_source_file', { repoId, path, text, expectedVersion });
  }
  sourceVersion(repoId: string, path: string) {
    return this.invoke<string>('source_file_version', { repoId, path });
  }
  readonly canRunAgents = true;
  agentAvailability() {
    return this.invoke<AgentAvailability[]>('agent_availability');
  }
  agentConnections() {
    return this.invoke<AgentConnections>('agent_connections');
  }
  observeStatus() {
    return this.invoke<ObserveStatus>('observe_status');
  }
  observeTargets(repoId: string) {
    return this.invoke<ObserveTargetState[]>('observe_targets', { repoId });
  }
  observePlan(repoId: string, target: ObserveTarget, install: boolean) {
    return this.invoke<ObservePlan>('observe_plan', { repoId, target, install });
  }
  observeApply(repoId: string, target: ObserveTarget, install: boolean, fingerprint: string) {
    return this.invoke<ObserveTargetState>('observe_apply', { repoId, target, install, fingerprint });
  }
  onObserved(onEvent: (e: ObservedEvent) => void) {
    return listenAll([['observed-event', onEvent]]);
  }
  genesisWatch(repoId: string) {
    return this.invoke<GenesisOverview>('genesis_watch', { repoId });
  }
  genesisVersion(repoId: string, id: number) {
    return this.invoke<string | null>('genesis_version', { repoId, id });
  }
  genesisCommitted(repoId: string, path: string) {
    return this.invoke<string | null>('genesis_committed', { repoId, path });
  }
  genesisClear(repoId: string) {
    return this.invoke<void>('genesis_clear', { repoId });
  }
  onGenesis(onBatch: (b: GenesisBatch) => void) {
    return listenAll([['genesis-changes', onBatch]]);
  }
  timeline(repoId: string) {
    return this.invoke<TimelineRead>('timeline_read', { repoId });
  }
  clearTimeline(repoId: string) {
    return this.invoke<boolean>('timeline_clear', { repoId });
  }
  startAgentRun(
    repoId: string,
    agent: AgentKind,
    prompt: string,
    continueConversation: boolean,
    slot: number,
    revision?: [string | null, string | null],
    relayFrom?: number,
  ) {
    return this.invoke<number>('start_agent_run', {
      repoId,
      agent,
      prompt,
      continueConversation,
      slot,
      revision,
      relayFrom,
    });
  }
  stopAgentRun(runId: number) {
    return this.invoke<boolean>('stop_agent_run', { runId });
  }
  newAgentConversation(repoId: string, agent: AgentKind, slot: number) {
    return this.invoke<void>('new_agent_conversation', { repoId, agent, slot });
  }
  onAgentEvents(onEvent: (e: RunEvent) => void, onEnded: (e: RunEnded) => void) {
    return listenAll([
      ['agent-event', onEvent],
      ['agent-run-ended', onEnded],
    ]);
  }
  readonly canRunChecks = true;
  runCheck(repoId: string, command: string) {
    return this.invoke<number>('run_check', { repoId, command });
  }
  readFindings(repoId: string) {
    return this.invoke<KnownFindings>('findings_read', { repoId });
  }
  acceptLostFindings(repoId: string) {
    return this.invoke<void>('findings_accept_loss', { repoId });
  }
  stopCheck(runId: number) {
    return this.invoke<boolean>('stop_check', { runId });
  }
  onCheckEnded(onEnded: (e: CheckEnded) => void) {
    return listenAll([['check-ended', onEnded]]);
  }
  readonly canSaveHistory = true;
  loadHistory(repoId: string) {
    return this.invoke<Record<string, HistoryRecord[]>>('conversation_history', { repoId, action: 'load' });
  }
  async saveHistory(repoId: string, key: string, records: HistoryRecord[]) {
    await this.invoke('conversation_history', { repoId, action: 'save', key, records });
  }
  async clearHistory(repoId: string) {
    await this.invoke('conversation_history', { repoId, action: 'clear' });
  }
  readonly canSaveNotices = true;
  loadNotices() {
    return this.invoke<SavedNotice[]>('notice_history', { action: 'load' });
  }
  async saveNotices(notices: SavedNotice[]) {
    await this.invoke('notice_history', { action: 'save', notices });
  }
  async clearNotices() {
    await this.invoke('notice_history', { action: 'clear' });
  }
  readonly canSaveRelayLog = true;
  loadRelayLog(repoId: string) {
    return this.invoke<RelayLogEntry[]>('relay_log', { repoId, action: 'load' });
  }
  async recordRelayLog(repoId: string, entries: RelayLogEntry[]) {
    await this.invoke('relay_log', { repoId, action: 'record', entries });
  }
  async clearRelayLog(repoId: string) {
    await this.invoke('relay_log', { repoId, action: 'clear' });
  }
  onClosing(save: () => Promise<unknown>) {
    return listenAll([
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
  watchRepository(repoId: string | null) {
    return this.invoke<boolean>('watch_repository', { repoId });
  }
  onRepositoryChanged(onChanged: (e: RepositoryChanged) => void) {
    return listenAll([['repository-changed', onChanged]]);
  }
  notifyDesktop(title: string, body?: string) {
    return this.invoke<boolean>('desktop_notify', { title, body: body ?? null });
  }
  reportUnsaved(files: number) {
    return this.invoke<void>('set_unsaved', { files });
  }
  setCompactWindow(compact: boolean, alwaysOnTop: boolean) {
    return this.invoke<void>('set_compact_window', { compact, alwaysOnTop });
  }
  windowBehavior() {
    return this.invoke<WindowBehavior>('get_window_behavior');
  }
  setWindowBehavior(behavior: Pick<WindowBehavior, 'onClose' | 'onMinimize'>) {
    return this.invoke<WindowBehavior>('set_window_behavior', { behavior });
  }
  updateInfo() {
    return this.invoke<UpdateInfo>('update_info');
  }
  checkUpdate() {
    return this.invoke<AvailableUpdate | null>('update_check');
  }
  installUpdate() {
    return this.invoke<void>('update_install');
  }
}

/** Subscribe to shell events; the returned function unsubscribes, even before `listen` resolves. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function listenAll(handlers: [string, (payload: any) => void][]): () => void {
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

interface DevLibraryState {
  favorites: string[];
  forgotten: string[];
  opened: Record<string, number>;
}

/** Development-only bridge backed by the Vite middleware in dev/devBridge.ts. */
class DevBridge extends NoAgents implements SpectraBridge {
  readonly kind = 'dev' as const;
  readonly canPick = false;
  private static readonly KEY = 'spectra.devLibrary.v1';
  private async get<T>(path: string): Promise<T> {
    const r = await fetch(`/__spectra${path}`);
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return body as T;
  }
  private state(): DevLibraryState {
    try {
      return { favorites: [], forgotten: [], opened: {}, ...JSON.parse(localStorage.getItem(DevBridge.KEY) ?? '{}') };
    } catch {
      return { favorites: [], forgotten: [], opened: {} };
    }
  }
  private save(s: DevLibraryState) {
    localStorage.setItem(DevBridge.KEY, JSON.stringify(s));
  }
  async listLibrary(): Promise<LibraryItem[]> {
    const s = this.state();
    const repos = await this.get<{ id: string; name: string; path: string }[]>('/repos');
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
  async openInitial() {
    const repos = await this.get<{ id: string; name: string }[]>('/repos');
    const wanted = new URLSearchParams(location.search).get('repo');
    const choice = repos.find((r) => r.name === wanted || r.id === wanted) ?? repos[0];
    return choice ? this.openLibrary(choice.id) : null;
  }
  async pickRepository() {
    return null;
  }
  async openLibrary(key: string) {
    const scene = await this.get<Scene>(`/scene?repo=${encodeURIComponent(key)}`);
    const s = this.state();
    s.opened[key] = Math.floor(Date.now() / 1000);
    s.forgotten = s.forgotten.filter((k) => k !== key);
    this.save(s);
    return { repoId: key, scene };
  }
  async setFavorite(key: string, favorite: boolean) {
    const s = this.state();
    s.favorites = s.favorites.filter((k) => k !== key).concat(favorite ? [key] : []);
    this.save(s);
  }
  async forget(key: string) {
    const s = this.state();
    s.forgotten = [...new Set([...s.forgotten, key])];
    this.save(s);
  }
  async openWorktree(): Promise<OpenedRepository> {
    throw new Error(
      'Opening other worktrees needs the desktop app; add the worktree to SPECTRA_DEV_REPOS to browse it here.',
    );
  }
  rescan(repoId: string) {
    return this.get<Scene>(`/scene?repo=${encodeURIComponent(repoId)}`);
  }
  readSource(repoId: string, path: string) {
    return this.get<SourceFile>(`/read?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(path)}`);
  }
}

class UnavailableBridge extends NoAgents implements SpectraBridge {
  readonly kind = 'tauri' as const;
  readonly canPick = false;
  private fail(): never {
    throw new Error('Spectra must run inside the desktop shell');
  }
  async openInitial() {
    return null;
  }
  async listLibrary() {
    return [];
  }
  async pickRepository(): Promise<OpenedRepository | null> {
    return this.fail();
  }
  async openLibrary(): Promise<OpenedRepository> {
    return this.fail();
  }
  async setFavorite(): Promise<void> {
    return this.fail();
  }
  async forget(): Promise<void> {
    return this.fail();
  }
  async openWorktree(): Promise<OpenedRepository> {
    return this.fail();
  }
  async rescan(): Promise<Scene> {
    return this.fail();
  }
  async readSource(): Promise<SourceFile> {
    return this.fail();
  }
}

export const bridge: SpectraBridge = isTauri
  ? new TauriBridge()
  : import.meta.env.DEV
    ? new DevBridge()
    : new UnavailableBridge();

export type * from './types';
