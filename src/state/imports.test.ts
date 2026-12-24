import { describe, expect, it } from 'vitest';
import { import_specifiers, is_script, resolve_import } from './imports';

describe('import_specifiers', () => {
  it('finds relative static, dynamic, re-export and require specifiers once each', () => {
    const text = [
      "import a from './a';",
      'import { b } from "../lib/b.js";',
      "import './side';",
      "export * from './a';",
      "const c = await import('./c');",
      "const d = require('./d');",
      "import react from 'react';",
      "import x from '@scope/x';",
    ].join('\n');
    expect(import_specifiers(text)).toEqual(['./a', '../lib/b.js', './side', './c', './d']);
  });
});

describe('resolve_import', () => {
  const files = new Set(['src/a.ts', 'src/ui/index.tsx', 'lib/b.ts', 'lib/c.js', 'src/data.json']);
  const has = (p: string) => files.has(p);

  it('adds extensions, maps .js to .ts and finds folder index files', () => {
    expect(resolve_import('src/main.ts', './a', has)).toBe('src/a.ts');
    expect(resolve_import('src/main.ts', '../lib/b.js', has)).toBe('lib/b.ts');
    expect(resolve_import('src/main.ts', '../lib/c.js', has)).toBe('lib/c.js');
    expect(resolve_import('src/main.ts', './ui', has)).toBe('src/ui/index.tsx');
  });

  it('prefers the source TypeScript reads for an emitted extension', () => {
    const among =
      (...files: string[]) =>
      (p: string) =>
        files.includes(p);
    expect(resolve_import('main.ts', './dep.js', among('dep.ts', 'dep.js'))).toBe('dep.ts');
    expect(resolve_import('main.ts', './dep.mjs', among('dep.ts', 'dep.mts', 'dep.mjs'))).toBe('dep.mts');
    expect(resolve_import('main.ts', './dep.mjs', among('dep.ts', 'dep.mjs'))).toBe('dep.mjs');
    expect(resolve_import('main.ts', './dep.cjs', among('dep.d.cts', 'dep.cjs'))).toBe('dep.d.cts');
    expect(resolve_import('main.ts', './dep.jsx', among('dep.ts', 'dep.jsx'))).toBe('dep.ts');
    expect(resolve_import('main.ts', './dep', among('dep/index.ts', 'dep.js'))).toBe('dep/index.ts');
  });

  it('ignores missing files, non-scripts and paths outside the repository', () => {
    expect(resolve_import('src/main.ts', './missing', has)).toBeNull();
    expect(resolve_import('src/main.ts', './data.json', has)).toBeNull();
    expect(resolve_import('main.ts', '../../etc/passwd', has)).toBeNull();
  });

  it('recognises scripts', () => {
    expect(is_script('a.tsx')).toBe(true);
    expect(is_script('types.d.ts')).toBe(true);
    expect(is_script('a.json')).toBe(false);
  });
});
