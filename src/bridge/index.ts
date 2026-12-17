import type { OpenedRepository, RepoChoice, Scene, SourceFile, SpectraBridge } from './types';

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

class TauriBridge implements SpectraBridge {
  readonly kind = 'tauri' as const;
  private async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(cmd, args);
  }
  async listRepositories(): Promise<RepoChoice[]> {
    return [];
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
  async openById(): Promise<OpenedRepository> {
    throw new Error('Repositories are opened through the native picker in the desktop app');
  }
  rescan(repoId: string) {
    return this.invoke<Scene>('rescan_repository', { repoId });
  }
  readSource(repoId: string, path: string) {
    return this.invoke<SourceFile>('read_source_file', { repoId, path });
  }
}

/** Development-only bridge backed by the Vite middleware in dev/devBridge.ts. */
class DevBridge implements SpectraBridge {
  readonly kind = 'dev' as const;
  private async get<T>(path: string): Promise<T> {
    const r = await fetch(`/__spectra${path}`);
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return body as T;
  }
  listRepositories() {
    return this.get<RepoChoice[]>('/repos');
  }
  async openInitial() {
    const repos = await this.listRepositories();
    const wanted = new URLSearchParams(location.search).get('repo');
    const choice = repos.find((r) => r.name === wanted || r.id === wanted) ?? repos[0];
    return choice ? this.openById(choice.id) : null;
  }
  async pickRepository() {
    return null;
  }
  async openById(id: string) {
    const scene = await this.get<Scene>(`/scene?repo=${encodeURIComponent(id)}`);
    return { repoId: id, scene };
  }
  rescan(repoId: string) {
    return this.get<Scene>(`/scene?repo=${encodeURIComponent(repoId)}`);
  }
  readSource(repoId: string, path: string) {
    return this.get<SourceFile>(`/read?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(path)}`);
  }
}

class UnavailableBridge implements SpectraBridge {
  readonly kind = 'tauri' as const;
  private fail(): never {
    throw new Error('Spectra must run inside the desktop shell');
  }
  async listRepositories() {
    return [];
  }
  async openInitial() {
    return null;
  }
  async pickRepository(): Promise<OpenedRepository | null> {
    return this.fail();
  }
  async openById(): Promise<OpenedRepository> {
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
