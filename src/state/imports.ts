/**
 * Relative import discovery for the editor's built-in TypeScript/JavaScript
 * language service. Pure functions: they read text and a set of known paths,
 * never the disk.
 */

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bexport\s+\*\s+from\s*)['"](\.{1,2}\/[^'"\n]*)['"]/g;

/** Relative module specifiers ("./a", "../b/c.js") referenced by a script, in order, without duplicates. */
export function import_specifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SPEC)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** Extensions tried for a specifier without one: TypeScript sources (file, then folder index) before JavaScript. */
const TS_EXTS = ['.ts', '.tsx', '.d.ts'];
const JS_EXTS = ['.js', '.jsx'];
/** What TypeScript reads for a specifier written with an emitted extension, in its order. */
const SUBSTITUTES: Record<string, string[]> = {
  '.js': ['.ts', '.tsx', '.d.ts', '.js', '.jsx'],
  '.jsx': ['.tsx', '.ts', '.d.ts', '.jsx', '.js'],
  '.mjs': ['.mts', '.d.mts', '.mjs'],
  '.cjs': ['.cts', '.d.cts', '.cjs'],
};

/** True for files the TypeScript language service can read. */
export function is_script(path: string): boolean {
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
 * the way the editor's TypeScript service (Node resolution) would: an emitted extension (`.js`,
 * `.mjs`, …) is read as its source first (`.ts`, `.mts`, …), otherwise the
 * exact file, an added extension, or a folder's index file.
 */
export function resolve_import(from: string, spec: string, has: (path: string) => boolean): string | null {
  const dir = from.split('/').slice(0, -1);
  const target = normalize([...dir, ...spec.split('/')]);
  if (!target) return null;
  const ext = /\.(?:[cm]?js|jsx)$/.exec(target)?.[0];
  const candidates = ext
    ? SUBSTITUTES[ext].map((e) => target.slice(0, -ext.length) + e)
    : [target, ...[TS_EXTS, JS_EXTS].flatMap((exts) => [...exts.map((e) => target + e), ...exts.map((e) => `${target}/index${e}`)])];
  return candidates.find((c) => is_script(c) && has(c)) ?? null;
}
