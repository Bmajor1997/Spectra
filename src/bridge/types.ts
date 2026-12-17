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
}
