// The workloads of check_performance.mjs, on a made-up repository. docs/BENCHMARKS.md covers more sizes.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILES = 10_000;
const BINARY = join('src-tauri/target/release', process.platform === 'win32' ? 'spectra-index.exe' : 'spectra-index');

/** Breadth-first folders of 12 files with up to 6 folders each, as in bench/scale.bench.test.ts. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'performance-'));
  const queue = [root];
  for (let made = 0; made < FILES;) {
    const folder = queue.shift();
    mkdirSync(folder, { recursive: true });
    for (let i = 0; i < 12 && made < FILES; i++, made++) writeFileSync(join(folder, `file${i}.ts`), `export const v = ${made};\n`);
    for (let i = 0; i < 6; i++) queue.push(join(folder, `mod${i}`));
  }
  return root;
}
const scene = (root) => execFileSync(BINARY, ['scene', root], { maxBuffer: 2 ** 30, encoding: 'utf8' });
const data = '10,000 made-up files';

export const workloads = [
  {
    name: 'A repository is indexed and laid out',
    capability: 'SPECTRA-OPEN-001',
    data,
    unit: 'ms',
    method: 'Release build of spectra-index: read, index, lay out and write the scene',
    repeats: 12,
    warm: 1,
    prepare: async () => {
      const root = repository();
      return {
        once: () => {
          const began = performance.now();
          scene(root);
          return performance.now() - began;
        },
        close: () => rmSync(root, { recursive: true, force: true }),
      };
    },
  },
  {
    name: 'The spatial view prepares a repository',
    capability: 'SPECTRA-OPEN-001',
    data,
    unit: 'ms',
    method: 'SceneModel and visible_set from the scene of the indexer',
    repeats: 20,
    warm: 3,
    prepare: async () => {
      const { SceneModel } = await import('../src/scene/model.ts');
      const { visible_set } = await import('../src/scene/detail.ts');
      const root = repository();
      const read = JSON.parse(scene(root));
      rmSync(root, { recursive: true, force: true });
      return {
        once: () => {
          const began = performance.now();
          visible_set(new SceneModel(read), { focus: 0, mode: 'focus', density: 'balanced' });
          return performance.now() - began;
        },
      };
    },
  },
];
