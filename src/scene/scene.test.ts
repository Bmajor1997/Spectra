import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Scene, SceneNode } from '../bridge/types';
import { NavHistory } from './history';
import { SceneModel, stable_number, line_for, list_rows, node_radius } from './model';
import { fuzzy_score, search } from './search';
import { build_links, link_segments } from './silk';

/** Small synthetic tree used only as unit-test input. */
function fixture(): Scene {
  const paths = ['', 'src', 'src/app.tsx', 'src/ui', 'src/ui/star.tsx', 'src/ui/silk.tsx', 'docs', 'docs/guide.md', 'README.md'];
  const nodes: SceneNode[] = paths.map((p, i) => ({
    id: i.toString(16).padStart(16, '0'),
    parent: null,
    name: p.split('/').pop() || 'repo',
    path: p,
    kind: i === 0 ? 'root' : p.includes('.') ? 'file' : 'dir',
    depth: p ? p.split('/').length : 0,
    size: 1,
    files: 0,
    descendants: 0,
    children: [],
    pos: [i * 3, i % 2, 0 - i + 0],
    changedBelow: 0,
    isSymlink: false,
  }));
  nodes.forEach((n, i) => {
    if (i === 0) return;
    const parentPath = n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '';
    n.parent = paths.indexOf(parentPath);
    nodes[n.parent].children.push(i);
  });
  nodes[5].change = 'modified';
  return {
    schema: 1,
    repo: { name: 'repo', root: '/r', isGit: true, branch: 'main', head: null, worktrees: [] },
    nodes,
    unindexedChanges: [],
    stats: { dirs: 3, files: 5, maxDepth: 3, changed: 1, truncated: false, radius: 30, indexMs: 0, layoutMs: 0 },
  };
}

describe('the map as a list', () => {
  const lines = (open: string[]) =>
    list_rows(new SceneModel(fixture()).nodes, new Set(open)).map((r) => `${r.level} ${r.at}/${r.of} ${r.node}`);
  it('lists open folders only, folders first, each with its place', () => {
    expect(lines([])).toEqual(['1 1/1 0']);
    // docs, src, README.md; then src holds ui before app.tsx.
    expect(lines([''])).toEqual(['1 1/1 0', '2 1/3 6', '2 2/3 1', '2 3/3 8']);
    expect(lines(['', 'src'])).toEqual(['1 1/1 0', '2 1/3 6', '2 2/3 1', '3 1/2 3', '3 2/2 2', '2 3/3 8']);
    // An open folder inside a closed one is not listed.
    expect(lines(['', 'src/ui'])).toHaveLength(4);
  });
  it('shows what is inside a closed folder on that folder', () => {
    const { nodes } = new SceneModel(fixture());
    const at = (open: string[], node: number) =>
      line_for(nodes, new Set(list_rows(nodes, new Set(open)).map((r) => r.node)), node);
    expect(at([], 4)).toBe(0);
    expect(at([''], 4)).toBe(1);
    expect(at(['', 'src', 'src/ui'], 4)).toBe(4);
  });
});

describe('SceneModel', () => {
  it('computes trails and ancestors', () => {
    const m = new SceneModel(fixture());
    expect(m.trail(m.byPath.get('src/ui/star.tsx')!).map((i) => m.nodes[i].path)).toEqual(['', 'src', 'src/ui', 'src/ui/star.tsx']);
  });

  it('semantic zoom reveals children of the focused folder', () => {
    const m = new SceneModel(fixture());
    const ui = m.byPath.get('src/ui')!;
    const star = m.byPath.get('src/ui/star.tsx')!;
    const atOverview = m.visibility(0, 3);
    expect(atOverview[star]).toBe(0);
    const focused = m.visibility(ui, 3);
    expect(focused[star]).toBe(1);
  });

  it('keeps uncommitted changes and their ancestors visible', () => {
    const m = new SceneModel(fixture());
    const v = m.visibility(0, 3);
    expect(v[m.byPath.get('src/ui/silk.tsx')!]).toBe(1);
    expect(v[m.byPath.get('src/ui')!]).toBe(1);
  });

  it('star radius is hierarchical and constant per node', () => {
    const m = new SceneModel(fixture());
    expect(node_radius(m.nodes[0])).toBeGreaterThan(node_radius(m.nodes[1]));
    expect(node_radius(m.nodes[1])).toBeGreaterThan(node_radius(m.nodes[2]));
  });

  it('idUnit is deterministic and in range', () => {
    expect(stable_number('abc', 1)).toBe(stable_number('abc', 1));
    expect(stable_number('abc', 1)).not.toBe(stable_number('abc', 2));
    for (let i = 0; i < 200; i++) {
      const u = stable_number(i.toString(16), i);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(1);
    }
  });
});

describe('search', () => {
  it('ranks basename matches above deep path subsequences', () => {
    const m = new SceneModel(fixture());
    const hits = search(m.nodes, 'star');
    expect(m.nodes[hits[0].index].path).toBe('src/ui/star.tsx');
    expect(fuzzy_score('zz', 'src/app.tsx')).toBeNull();
    expect(search(m.nodes, '   ')).toEqual([]);
  });
});

describe('NavHistory', () => {
  it('supports back/forward and truncates forward history on push', () => {
    const h = new NavHistory('');
    h.push('src');
    h.push('src/ui');
    expect(h.back()).toBe('src');
    expect(h.canForward).toBe(true);
    h.push('docs');
    expect(h.canForward).toBe(false);
    expect(h.back()).toBe('src');
    expect(h.back()).toBe('');
    expect(h.back()).toBeNull();
    h.prune((p) => p !== 'src');
    expect(h.current).toBe('');
  });
});

describe('silk geometry', () => {
  it('emits one ribbon per connection with consistent buffer sizes', () => {
    const m = new SceneModel(fixture());
    const s = build_links(m);
    expect(s.edgeCount).toBe(m.size - 1);
    const samples = m.nodes.filter((n) => n.parent !== null).reduce((a, n) => a + link_segments(n.kind) + 1, 0);
    expect(s.position.length).toBe(samples * 2 * 3);
    expect(s.params.length).toBe(samples * 2 * 4);
    expect(Math.max(...s.index)).toBeLessThan(samples * 2);
    expect(s.position.every(Number.isFinite)).toBe(true);
  });

  it('is deterministic and starts/ends exactly at the stars', () => {
    const m = new SceneModel(fixture());
    const a = build_links(m);
    const b = build_links(m);
    expect(Array.from(a.position)).toEqual(Array.from(b.position));
    // First filament (child 1) starts at the root and ends at child 1.
    expect(Array.from(a.position.slice(0, 3)).map((v) => v + 0)).toEqual(m.nodes[0].pos.map((v) => v + 0));
    const last = (link_segments(m.nodes[1].kind) * 2 + 1) * 3;
    expect(Array.from(a.position.slice(last, last + 3)).map((v) => +v.toFixed(4))).toEqual(m.nodes[1].pos);
  });
});

// Contract test: the scene emitted by the real Rust core must satisfy the
// invariants the renderer relies on. Local JS-only runs may omit the binary.
const exe = process.platform === 'win32' ? 'spectra-index.exe' : 'spectra-index';
const bin = ['release', 'debug']
  .map((profile) => path.resolve('src-tauri', 'target', profile, exe))
  .find((candidate) => fs.existsSync(candidate));
describe.skipIf(!bin && process.env.SPECTRA_REQUIRE_INDEXER !== '1')('Rust core contract', () => {
  it('indexes a disposable repository into a well-formed scene', () => {
    if (!bin) throw new Error('Build spectra-index before running the required Rust core contract');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-contract-'));
    let scene: Scene;
    try {
      fs.mkdirSync(path.join(root, 'src'));
      fs.mkdirSync(path.join(root, 'ignored'));
      fs.writeFileSync(path.join(root, '.gitignore'), 'ignored/\n');
      fs.writeFileSync(path.join(root, 'src', 'model.ts'), 'export const model = 1;\n');
      fs.writeFileSync(path.join(root, 'ignored', 'sentinel.txt'), 'ignored fixture\n');
      const output = execFileSync(bin, ['scene', root], {
        encoding: 'utf8',
        env: { ...process.env, GIT_CEILING_DIRECTORIES: fs.realpathSync(os.tmpdir()) },
        timeout: 15_000,
      });
      scene = JSON.parse(output);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    expect(scene.schema).toBe(1);
    expect(scene.nodes[0].kind).toBe('root');
    const m = new SceneModel(scene);
    scene.nodes.forEach((n, i) => {
      expect(n.id).toMatch(/^[0-9a-f]{16}$/);
      if (i > 0) {
        expect(n.parent).not.toBeNull();
        expect(n.parent!).toBeLessThan(i);
        expect(scene.nodes[n.parent!].children).toContain(i);
      }
      expect(n.pos.every(Number.isFinite)).toBe(true);
    });
    expect(m.byPath.get('src/model.ts')).toBeDefined();
    expect(m.byPath.has('ignored/sentinel.txt')).toBe(false);
    expect(build_links(m).edgeCount).toBe(scene.nodes.length - 1);
  }, 20_000);
});
