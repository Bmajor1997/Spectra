// Lists read without checking that the item exists (`list[i].name` when `list[i]` may be missing).
//   node scripts/check-indexed-access.mjs            fail if any file has more than its recorded count
//   node scripts/check-indexed-access.mjs --update   record lower counts; it refuses to raise one
// TypeScript's noUncheckedIndexedAccess finds them. The code written before the check is recorded in
// indexed-access.json and may only go down; a file that is not listed there must have none. Tests are left out: there,
// a missing item already fails the test. ESLint refuses `list[i]!`, which would hide a read from this check.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RECORD = new URL('indexed-access.json', import.meta.url);

const tsc = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', '.', '--noEmit', '--pretty', 'false', '--noUncheckedIndexedAccess'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
const errors = [...tsc.stdout.matchAll(/^(\S.*?)\((\d+),\d+\): error (TS\d+: .*)$/gm)].map(([, file, line, message]) => ({ file, line, message }));
// Fail closed: a compiler that did not run must not look like a clean result.
if (tsc.error || (tsc.status !== 0 && !errors.length)) {
  console.error(tsc.error ?? (tsc.stdout || tsc.stderr));
  process.exit(1);
}

const counts = {};
for (const { file } of errors) if (!file.endsWith('.test.ts')) counts[file] = (counts[file] ?? 0) + 1;
const recorded = JSON.parse(readFileSync(RECORD, 'utf8'));
const sum_counts = (record) => Object.values(record).reduce((sum, count) => sum + count, 0);

const worse = Object.keys(counts).filter((file) => counts[file] > (recorded[file] ?? 0));
for (const file of worse) {
  console.log(`${file}: ${counts[file]} unchecked list reads, ${recorded[file] ?? 0} allowed`);
  for (const e of errors.filter((e) => e.file === file)) console.log(`  line ${e.line}  ${e.message}`);
}
if (worse.length) {
  console.log('\nCheck that the item exists before using it. Do not silence this with `!`.');
  process.exit(1);
}
if (process.argv.includes('--update')) writeFileSync(RECORD, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`);
const left = sum_counts(counts);
console.log(`INDEXED ACCESS OK: ${left} recorded reads left${left < sum_counts(recorded) ? ' (fewer than recorded: run npm run indexed -- --update)' : ''}`);
