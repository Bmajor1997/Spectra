// Design tokens stay the only source of sizes, weights, colours and layers.
//   node scripts/check-tokens.mjs
// src/shell.css (the new layout) may hold no raw value outside :root.
// src/styles.css is older: its raw values may only go down. When you remove some,
// lower the numbers here; never raise them.
import { readFileSync } from 'node:fs';

const RULES = {
  colour: /#[0-9a-f]{3,8}\b|\brgba?\(/gi,
  'font size': /font-size:\s*[\d.]+(?:px|rem|em)/g,
  'font weight': /font-weight:\s*\d+/g,
  layer: /z-index:\s*-?\d+/g,
};
const OLD_LIMIT = JSON.parse(readFileSync(new URL('./token-limits.json', import.meta.url), 'utf8'));

const rules = (file) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/:root\s*\{[^}]*\}/g, (c) => c.replace(/[^\n]/g, ' '));
const find = (css, re) =>
  css.split('\n').flatMap((line, i) => (line.match(re) ?? []).map((value) => ({ line: i + 1, value })));

let failed = false;
const shell = rules('shell.css');
for (const [name, re] of Object.entries(RULES))
  for (const { line, value } of find(shell, re)) {
    failed = true;
    console.log(`src/shell.css:${line}  raw ${name} "${value}": use a token from :root`);
  }
const old = rules('styles.css');
for (const [name, re] of Object.entries(RULES)) {
  const n = find(old, re).length;
  if (n > OLD_LIMIT[name]) {
    failed = true;
    console.log(`src/styles.css: ${n} raw ${name}s, at most ${OLD_LIMIT[name]} allowed: use a token for the new ones`);
  } else if (n < OLD_LIMIT[name]) console.log(`src/styles.css: ${n} raw ${name}s; lower the limit from ${OLD_LIMIT[name]}`);
}
console.log(failed ? 'TOKENS FAILED' : 'TOKENS OK');
process.exit(failed ? 1 : 0);
