/**
 * Scale benchmark on SYNTHETIC repositories.
 *
 * The trees generated here are artificial (named `spectra-synthetic-<n>` in
 * the temp directory, files contain one line). They measure how Spectra's
 * own code scales with file count; they say nothing about any real project.
 * Run: `npm run bench` (builds the release indexer first).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { it } from 'vitest';
import type { Scene } from '../src/bridge/types';
import { node_emphasis, visible_set, zoom_expansion } from '../src/scene/detail';
import { label_priority } from '../src/scene/labels';
import { SceneModel } from '../src/scene/model';
import { build_links } from '../src/scene/silk';

const SIZES = (process.env.SPECTRA_BENCH_SIZES ?? '100,1000,10000,50000,100000,150000').split(',').map(Number);
const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'spectra-index.exe' : 'spectra-index');

/** Deterministic synthetic tree: breadth-first folders of 12 files, up to 6 subfolders each. */
function make_fixture(files: number): string {
  const dir = path.join(os.tmpdir(), `spectra-synthetic-${files}`);
  // The marker lives beside the tree so it is not counted as a file.
  const marker = `${dir}.complete`;
  if (fs.existsSync(marker)) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  let made = 0;
  const queue = [dir];
  while (made < files) {
    const d = queue.shift()!;
    fs.mkdirSync(d, { recursive: true });
    for (let f = 0; f < 12 && made < files; f++, made++) fs.writeFileSync(path.join(d, `file${f}.ts`), `export const v = ${made};\n`);
    for (let s = 0; s < 6; s++) queue.push(path.join(d, `mod${s}`));
  }
  fs.writeFileSync(marker, 'synthetic benchmark fixture; safe to delete\n');
  return dir;
}

function median(f: () => void, runs = 5): number {
  const t: number[] = [];
  for (let i = 0; i < runs; i++) {
    const a = performance.now();
    f();
    t.push(performance.now() - a);
  }
  return t.sort((a, b) => a - b)[Math.floor(runs / 2)];
}

it('scales', () => {
  execFileSync('cargo', ['build', '--release', '--locked', '-p', 'spectra-core', '--bin', 'spectra-index'], {
    cwd: path.join(ROOT, 'src-tauri'),
    stdio: 'inherit',
  });
  const rows: string[] = [];
  for (const n of SIZES) {
    const dir = make_fixture(n);
    const t0 = performance.now();
    const json = execFileSync(BIN, ['scene', dir], { maxBuffer: 1 << 30 }).toString();
    const wall = performance.now() - t0;
    const scene = JSON.parse(json) as Scene;
    let model!: SceneModel;
    const tModel = median(() => (model = new SceneModel(scene)));
    const focus = model.nodes.findIndex((x) => x.path === 'mod0');
    const tVis = median(() => visible_set(model, { focus: Math.max(0, focus), mode: 'focus', density: 'balanced' }));
    const shown = visible_set(model, { focus: 0, mode: 'focus', density: 'balanced' });
    model.local_radius_cached(0);
    const cam = model.nodes[Math.max(0, focus)].pos;
    const tZoom = median(() => zoom_expansion(model, [cam[0], cam[1], cam[2] + 2], new Set(), shown));
    const tEmph = median(() => node_emphasis(model, { focus: Math.max(0, focus), selected: null, mode: 'focus' }));
    const tLabels = median(() => label_priority(model, { focus: 0, selected: null, hovered: null, showLabels: true }));
    const tSilk = median(() => build_links(model), 3);
    const s = scene.stats;
    rows.push(
      `| ${n.toLocaleString('en-US')} | ${s.files.toLocaleString('en-US')}${s.truncated ? ' (capped)' : ''} | ${s.indexMs.toFixed(0)} | ${s.layoutMs.toFixed(0)} | ${wall.toFixed(0)} | ${(json.length / 1e6).toFixed(1)} | ${tModel.toFixed(1)} | ${tVis.toFixed(1)} | ${tZoom.toFixed(1)} | ${tEmph.toFixed(1)} | ${tLabels.toFixed(2)} | ${tSilk.toFixed(0)} |`,
    );
  }
  const table = [
    '| Synthetic files | Indexed | Index ms | Layout ms | Indexer wall ms | Scene MB | Model ms | Visibility ms | Zoom check ms | Emphasis ms | Labels ms | Silk build ms |',
    '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows,
  ].join('\n');
  console.log(`\n${table}\n`);
  fs.writeFileSync(path.join(os.tmpdir(), 'spectra-bench.md'), table + '\n');
});
