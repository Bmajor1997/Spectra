// A coverage file as a short Markdown list for the workflow summary.
//   node scripts/coverage-summary.mjs FILE [crates=N] [shell=N]
// FILE is Vitest's coverage-summary.json or cargo llvm-cov --json. For Rust, the library crates and the desktop shell
// are listed apart, and it fails when a part's line coverage is below its N percent. Vitest has its own floors.
import { readFileSync } from 'node:fs';

const [file, ...floors] = process.argv.slice(2);
const KINDS = ['lines', 'functions', 'statements', 'branches', 'regions'];
const report = JSON.parse(readFileSync(file, 'utf8'));

function add_up(files) {
  const totals = {};
  for (const { summary } of files)
    for (const kind of KINDS) {
      totals[kind] ??= { covered: 0, total: 0 };
      totals[kind].covered += summary[kind]?.covered ?? 0;
      totals[kind].total += summary[kind]?.count ?? 0;
    }
  return totals;
}

const files = report.data?.[0]?.files;
const is_crate = (f) => f.filename.replaceAll('\\', '/').includes('/crates/');
const parts = files
  ? { crates: ['Rust library crates', add_up(files.filter(is_crate))], shell: ['Rust desktop shell', add_up(files.filter((f) => !is_crate(f)))] }
  : { frontend: ['Frontend', report.total] };

const percent = (part) => (100 * part.covered) / part.total;
for (const [title, totals] of Object.values(parts)) {
  if (!totals?.lines?.total) throw new Error(`${title}: no lines measured`);
  console.log(`## ${title}: test coverage\n`);
  for (const kind of KINDS) if (totals[kind]?.total) console.log(`- ${kind}: ${percent(totals[kind]).toFixed(1)}% (${totals[kind].covered} of ${totals[kind].total})`);
  console.log('');
}
for (const floor of floors) {
  const [name, least] = floor.split('=');
  const lines = parts[name]?.[1].lines;
  if (!lines || !Number(least)) throw new Error(`Unknown floor ${floor}`);
  if (percent(lines) < Number(least)) {
    console.log(`${parts[name][0]}: line coverage is below its floor of ${least}%.`);
    process.exitCode = 1;
  }
}
