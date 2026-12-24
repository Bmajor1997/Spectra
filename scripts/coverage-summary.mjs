// A coverage file as a short Markdown list for the workflow summary.
//   node scripts/coverage-summary.mjs FILE      Vitest's coverage-summary.json or cargo llvm-cov --json
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const rust = report.data?.[0]?.totals;
const totals = rust ?? report.total;
if (!totals) throw new Error('Not a coverage report');
console.log(`## ${rust ? 'Rust library crates' : 'Frontend'}: test coverage\n`);
for (const kind of ['lines', 'functions', 'statements', 'branches', 'regions']) {
  const part = totals[kind];
  const all = part?.total ?? part?.count;
  if (all) console.log(`- ${kind}: ${(part.pct ?? part.percent).toFixed(1)}% (${part.covered} of ${all})`);
}
