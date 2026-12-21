import { describe, expect, it } from 'vitest';
import { importSpecifiers, isScript, resolveImport } from './imports';

describe('importSpecifiers', () => {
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
    expect(importSpecifiers(text)).toEqual(['./a', '../lib/b.js', './side', './c', './d']);
  });
});

describe('resolveImport', () => {
  const files = new Set(['src/a.ts', 'src/ui/index.tsx', 'lib/b.ts', 'lib/c.js', 'src/data.json']);
  const has = (p: string) => files.has(p);

  it('adds extensions, maps .js to .ts and finds folder index files', () => {
    expect(resolveImport('src/main.ts', './a', has)).toBe('src/a.ts');
    expect(resolveImport('src/main.ts', '../lib/b.js', has)).toBe('lib/b.ts');
    expect(resolveImport('src/main.ts', '../lib/c.js', has)).toBe('lib/c.js');
    expect(resolveImport('src/main.ts', './ui', has)).toBe('src/ui/index.tsx');
  });

  it('prefers the source TypeScript reads for an emitted extension', () => {
    const in_ =
      (...files: string[]) =>
      (p: string) =>
        files.includes(p);
    expect(resolveImport('main.ts', './dep.js', in_('dep.ts', 'dep.js'))).toBe('dep.ts');
    expect(resolveImport('main.ts', './dep.mjs', in_('dep.ts', 'dep.mts', 'dep.mjs'))).toBe('dep.mts');
    expect(resolveImport('main.ts', './dep.mjs', in_('dep.ts', 'dep.mjs'))).toBe('dep.mjs');
    expect(resolveImport('main.ts', './dep.cjs', in_('dep.d.cts', 'dep.cjs'))).toBe('dep.d.cts');
    expect(resolveImport('main.ts', './dep.jsx', in_('dep.ts', 'dep.jsx'))).toBe('dep.ts');
    expect(resolveImport('main.ts', './dep', in_('dep/index.ts', 'dep.js'))).toBe('dep/index.ts');
  });

  it('ignores missing files, non-scripts and paths outside the repository', () => {
    expect(resolveImport('src/main.ts', './missing', has)).toBeNull();
    expect(resolveImport('src/main.ts', './data.json', has)).toBeNull();
    expect(resolveImport('main.ts', '../../etc/passwd', has)).toBeNull();
  });

  it('recognises scripts', () => {
    expect(isScript('a.tsx')).toBe(true);
    expect(isScript('types.d.ts')).toBe(true);
    expect(isScript('a.json')).toBe(false);
  });
});
