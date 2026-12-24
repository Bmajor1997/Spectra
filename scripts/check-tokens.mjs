// Design tokens stay the only source of sizes, weights, colours and layers.
//   node scripts/check-tokens.mjs
// Neither stylesheet may hold a raw value outside :root (and :root.hc, the high-contrast theme's tokens).
import { readFileSync } from 'node:fs';

const RULES = {
  colour: /#[0-9a-f]{3,8}\b|\brgba?\(/gi,
  'font size': /font-size:\s*[\d.]+(?:px|rem|em)/g,
  'font weight': /font-weight:\s*\d+/g,
  layer: /z-index:\s*-?\d+/g,
};

const rules = (file) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/:root(?:\.hc)?\s*\{[^}]*\}/g, (c) => c.replace(/[^\n]/g, ' '));
const find = (css, re) =>
  css.split('\n').flatMap((line, i) => (line.match(re) ?? []).map((value) => ({ line: i + 1, value })));

let failed = false;
for (const file of ['shell.css', 'styles.css']) {
  const css = rules(file);
  for (const [name, re] of Object.entries(RULES))
    for (const { line, value } of find(css, re)) {
      failed = true;
      console.log(`src/${file}:${line}  raw ${name} "${value}": use a token from :root`);
    }
}
console.log(failed ? 'TOKENS FAILED' : 'TOKENS OK');
process.exit(failed ? 1 : 0);
