// Design tokens stay the only source of sizes, weights, colours and layers.
//   node scripts/check-tokens.mjs
// Neither stylesheet may hold a raw value outside :root (and :root.hc, the high-contrast theme's tokens).
// Every variable a sheet uses must exist where that sheet is loaded: the panel windows have styles.css alone.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES = {
  colour: /#[0-9a-f]{3,8}\b|\brgba?\(/gi,
  'font size': /font-size:\s*[\d.]+(?:px|rem|em)/g,
  'font weight': /font-weight:\s*\d+/g,
  layer: /z-index:\s*-?\d+/g,
};

const read_sheet = (file) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) =>
    c.replace(/[^\n]/g, ' '),
  );
const read_rules = (file) => read_sheet(file).replace(/:root(?:\.hc)?\s*\{[^}]*\}/g, (c) => c.replace(/[^\n]/g, ' '));
const defined_tokens = (text) => [...text.matchAll(/(--[\w-]+)['"]?\]?\s*:/g)].map((m) => m[1]);
const SRC = fileURLToPath(new URL('../src', import.meta.url));
/** Set on an element by the code. */
const inline = readdirSync(SRC, { recursive: true }).flatMap((f) => {
  if (!/\.tsx?$/.test(f)) return [];
  const code = readFileSync(join(SRC, f), 'utf8');
  return [...defined_tokens(code), ...[...code.matchAll(/setProperty\(\s*['"](--[\w-]+)/g)].map((m) => m[1])];
});
const LOADED = { 'shell.css': ['styles.css', 'shell.css'], 'styles.css': ['styles.css'] };
const find_matches = (css, re) =>
  css.split('\n').flatMap((line, i) => (line.match(re) ?? []).map((value) => ({ line: i + 1, value })));

let failed = false;
for (const file of ['shell.css', 'styles.css']) {
  const css = read_rules(file);
  for (const [name, re] of Object.entries(RULES))
    for (const { line, value } of find_matches(css, re)) {
      failed = true;
      console.log(`src/${file}:${line}  raw ${name} "${value}": use a token from :root`);
    }
  const known = new Set([...inline, ...LOADED[file].flatMap((f) => defined_tokens(read_sheet(f)))]);
  for (const { line, value } of find_matches(read_sheet(file), /var\(--[\w-]+(?=\s*\))/g))
    if (!known.has(value.slice(4))) {
      failed = true;
      console.log(`src/${file}:${line}  ${value.slice(4)} is not defined where this sheet is loaded`);
    }
}
console.log(failed ? 'TOKENS FAILED' : 'TOKENS OK');
process.exit(failed ? 1 : 0);
