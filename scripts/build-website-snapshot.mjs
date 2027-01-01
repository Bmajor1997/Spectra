import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Publish only these files, from the commit being built. The runner's checkout,
// untracked files, and Git metadata never become part of the web artifact.
const files = [
  'README.md',
  'docs/ARCHITECTURE.md',
  'src/scene/flight.ts',
  'src/scene/model.ts',
  'src/scene/search.ts',
  'src/scene/silk.ts',
];
const indexer = path.resolve(
  'src-tauri/target/debug',
  process.platform === 'win32' ? 'spectra-index.exe' : 'spectra-index',
);
const stage = mkdtempSync(path.join(tmpdir(), 'spectra-website-'));
const repo = path.join(stage, 'Spectra');
try {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  for (const file of files) {
    const output = path.join(repo, file);
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(output, execFileSync('git', ['show', `${commit}:${file}`]));
  }

  const scene = JSON.parse(execFileSync(indexer, ['scene', repo], { encoding: 'utf8' }));
  scene.repo.root = 'github.com/Bmajor1997/Spectra';
  scene.repo.head = commit;

  const sources = Object.fromEntries(files.map((file) => {
    const source = JSON.parse(execFileSync(indexer, ['read', repo, file], { encoding: 'utf8' }));
    return [file, { ...source, editable: false }];
  }));
  writeFileSync('dist-website/repository.json', JSON.stringify({ scene, sources }));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
