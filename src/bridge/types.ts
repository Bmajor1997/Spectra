/** Mirrors `spectra_core::scene` (schema 1). */
export type NodeKind = 'root' | 'dir' | 'file';
export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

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

export interface Worktree {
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
}

export interface OpenedRepository {
  repoId: string;
  scene: Scene;
}

export interface RepoChoice {
  id: string;
  name: string;
}

/** Transport-independent access to the native core. */
export interface SpectraBridge {
  readonly kind: 'tauri' | 'dev';
  /** Repositories that can be opened without a picker (dev bridge only). */
  listRepositories(): Promise<RepoChoice[]>;
  openInitial(): Promise<OpenedRepository | null>;
  pickRepository(): Promise<OpenedRepository | null>;
  openById(id: string): Promise<OpenedRepository>;
  rescan(repoId: string): Promise<Scene>;
  readSource(repoId: string, path: string): Promise<SourceFile>;
}
