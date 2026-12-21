/**
 * Relative import discovery for the editor's built-in TypeScript/JavaScript
 * language service. Pure functions: they read text and a set of known paths,
 * never the disk.
 */

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bexport\s+\*\s+from\s*)['"](\.{1,2}\/[^'"\n]*)['"]/g;

/** Relative module specifiers ("./a", "../b/c.js") referenced by a script, in order, without duplicates. */
export function importSpecifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SPEC)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

const EXTS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** True for files the TypeScript language service can read. */
export function isScript(path: string): boolean {
  return /\.(?:[cm]?[jt]sx?|d\.ts)$/i.test(path);
}

function normalize(parts: string[]): string | null {
  const out: string[] = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..') {
      if (!out.length) return null; // Escapes the repository.
      out.pop();
    } else out.push(p);
  }
  return out.join('/');
}

/**
 * Resolve a relative specifier from a repository file to a known script path,
 * the way TypeScript's Node resolution would: exact file, `.js` written for a
 * `.ts` source, an added extension, or a folder's index file.
 */
export function resolveImport(from: string, spec: string, has: (path: string) => boolean): string | null {
  const dir = from.split('/').slice(0, -1);
  const target = normalize([...dir, ...spec.split('/')]);
  if (!target) return null;
  const stem = target.replace(/\.(?:[cm]?js|jsx)$/, '');
  const candidates = [
    target,
    ...(stem !== target ? EXTS.map((e) => stem + e) : []),
    ...EXTS.map((e) => target + e),
    ...EXTS.map((e) => `${target}/index${e}`),
  ];
  return candidates.find((c) => isScript(c) && has(c)) ?? null;
}
