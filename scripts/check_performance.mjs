// Measures what decides whether the product is usable, many times each, and compares it with the kept baseline.
//
//   node scripts/check_performance.mjs
//
// The workloads are in check_performance_workloads.mjs and the baselines in docs/PERFORMANCE_BASELINES.json. A shared
// runner is noisy, so a slow result is reported for a person to judge and never fails. Only a baseline that is
// incomplete, or that measures something else than its workload, is an error.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { workloads } from "./check_performance_workloads.mjs";

const BASELINES = "docs/PERFORMANCE_BASELINES.json";
const round = (n) => Math.round(n * 100) / 100;

/** The middle, the ends and the spread of the measurements. */
export function describe(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (part) => sorted[Math.round((sorted.length - 1) * part)];
  return {
    median: round(at(0.5)),
    lowest: round(sorted[0]),
    highest: round(sorted.at(-1)),
    // Half of the measurements lie this close together, compared with the median.
    spread: round((at(0.75) - at(0.25)) / at(0.5)),
  };
}

export function check_baselines(kept, planned) {
  const fields = [
    "revision",
    "date",
    "platform",
    "runner",
    "method",
    "data",
    "unit",
    "samples",
  ];
  const problems = [];
  for (const { name, data, unit } of planned) {
    const entry = kept.find((item) => item.name === name);
    if (!entry) problems.push(`${name}: no baseline`);
    else if (
      fields.some((field) => !entry[field]?.length) ||
      entry.samples.length < 10 ||
      !entry.samples.every((n) => Number.isFinite(n) && n > 0) ||
      !/^[0-9a-f]{40}$/.test(entry.revision)
    )
      problems.push(`${name}: the baseline is incomplete`);
    else if (entry.data !== data || entry.unit !== unit)
      problems.push(`${name}: the baseline measures something else`);
  }
  for (const { name } of kept)
    if (!planned.some((item) => item.name === name))
      problems.push(`${name}: a baseline without a workload`);
  return problems;
}

/** Slower than everything seen before, and by more than the normal spread of both. Only then is it worth a look. */
export function compare(samples, baseline) {
  const now = describe(samples),
    before = describe(baseline.samples);
  if (now.lowest > before.highest && now.median > before.median * 1.5)
    return "to review: slower than every kept measurement";
  return "within what was seen before";
}

async function main() {
  const kept = existsSync(BASELINES)
    ? JSON.parse(readFileSync(BASELINES, "utf8"))
    : [];
  const about = {
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    date: new Date().toISOString().slice(0, 10),
    platform: `${os.type()} ${os.release()}, Node ${process.version}`,
    runner: `${os.cpus()[0]?.model ?? "unknown"}, ${os.cpus().length} threads, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
  };
  const measured = [];
  for (const load of workloads) {
    const { once, close } = await load.prepare();
    const samples = [];
    try {
      // The first rounds include what only happens once, such as compiling.
      for (let i = -(load.warm ?? 0); i < load.repeats; i++) {
        const value = await once();
        if (i >= 0) samples.push(round(value));
      }
    } finally {
      await close?.();
    }
    const { name, capability, data, method, unit } = load;
    measured.push({
      name,
      capability,
      ...about,
      method,
      data,
      unit,
      samples,
      ...describe(samples),
    });
  }
  const problems = check_baselines(kept, workloads);
  for (const item of measured) {
    const before = kept.find((entry) => entry.name === item.name);
    item.result = before?.samples?.length
      ? compare(item.samples, before)
      : "no baseline yet";
  }
  writeFileSync(
    "functional-performance.json",
    JSON.stringify({ measured, problems }, null, 2) + "\n",
  );
  const lines = [
    "## Performance",
    `${about.runner}, ${about.platform}. A slow result is a hint for a person and stops nothing.`,
    "",
    "| Workload | Data | Median | Lowest to highest | Kept median | Result |",
    "|---|---|---|---|---|---|",
    ...measured.map((m) => {
      const before = kept.find((entry) => entry.name === m.name);
      return `| ${m.name} (${m.capability}) | ${m.data} | ${m.median} ${m.unit} | ${m.lowest} to ${m.highest} | ${before?.samples ? describe(before.samples).median : "none"} | ${m.result} |`;
    }),
    "",
  ].join("\n");
  console.log(lines);
  console.log("Kept record: " + JSON.stringify(measured));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines + "\n");
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
