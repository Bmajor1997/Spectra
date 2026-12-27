// Finds changes that weaken the checks this repository relies on: deleted, skipped or thinned-out tests, silenced
// warnings, and edits to the checks themselves. Such a change needs a reason in a commit message on the branch:
//
//   Safeguard-Change: the old test covered a screen that no longer exists
//
// The reason is printed with the findings for the reviewer. It explains the change; it does not approve it.
//
// This is an aid for the reviewer, not proof. It cannot see a weaker matcher, such as toBe(3) becoming toBeDefined().
//
//   node scripts/check-safeguards.mjs BASE HEAD
//
// CI runs the copy on the default branch, so a pull request cannot loosen the rules it is checked against. Someone could
// still remove the CI step itself, which the reviewer has to notice.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const TEST_FILE =
  /(^|\/)(tests?|__tests__|code_checks|browser_checks|browser|e2e|assurance)\/.*\.(js|mjs|cjs|ts|mts|tsx|py|rs|kt)$|\.(test|spec)\.\w+$|(^|\/)test_\w+\.py$|_test\.py$/;
// Test runners find most files by this part of the name; without it a test never runs.
const RUN_BY_NAME = /\.(test|spec)\.\w+$/;
const RUST_FILE = /\.rs$/;
const CODE_FILE =
  /\.(js|mjs|cjs|ts|mts|tsx|py|rs|kt|sh|ps1|ya?ml|gradle|css|html)$/;
// Files that decide what is checked, or how strictly.
const PROTECTED = [
  /^docs\/(PRODUCT_CAPABILITIES|PRODUCT_SURFACES|FUNCTIONAL_GAPS|FUNCTIONAL_ASSURANCE_REQUIREMENTS|PERFORMANCE_BASELINES)\.json$/,
  /^(docs\/FUNCTIONAL_ASSURANCE|AGENTS)\.md$/,
  /^\.github\/(workflows|reviewer|signer)\//,
  /^\.github\/CODEOWNERS$/,
  /(^|\/)(eslint\.config\.\w+|\.eslintrc[\w.]*|\.stylelintrc[\w.]*|\.htmlvalidate\.json|\.prettierignore|tsconfig[\w.]*\.json|knip(\.config)?\.json)$/,
  /(^|\/)(vitest|vite|jest|playwright)\.config\.\w+$|^browser_check_settings\.js$/,
  /^mutation\/[^/]+\.json$/,
  /^security\/[^/]+\.(cjs|js|py|sh)$|^security\/complexity-baseline\.json$/,
  /^(scripts|security)\/[^/]+\.(sh|ps1)$/,
  /^scripts\/(check[-_][\w-]+|coverage[\w-]*|indexed-access)\.(mjs|js|py|json)$/,
  /^assurance\/[^/]+\.py$/,
  // It scans a list of screens and has no assertion to count.
  /^e2e\/a11y\.mjs$/,
];
// A Tauri app allows what every file in this folder lists, so a new one widens access.
const CAPABILITY = /(^|\/)capabilities\/[^/]+\.(json|toml)$/;
const TAURI_CONFIG = /(^|\/)tauri(\.\w+)?\.conf\.json$/;
// Files whose only purpose is to make a scanner or a diff look away, so adding one counts too.
const SUPPRESSION =
  /(^|\/)(\.gitleaks\.toml|\.gitleaksignore|\.semgrepignore|osv-scanner\.toml|\.?zizmor\.ya?ml|\.trivyignore|\.gitattributes)$/;
const SKIPPED =
  /\b(describe|it|test|suite|t|ctx|context)\.(?:concurrent\.)?(skip|only|todo|fixme|skipIf|runIf|fails|failing)\b|\btest\.fail\(|(?<![.\w])(?:x(?:it|describe|test)|f(?:it|describe))\(\s*["'`]|@(?:unittest\.)?(?:skip|expectedFailure)|\bSkipTest\b|\bself\.skipTest\(|@pytest\.mark\.(skip|xfail)/;
// The option form, whatever its value, unless the value is empty, a new object or a function: "only: null" and
// "only: new Set(ids)" are ordinary data.
const SKIP_OPTION =
  /(?:^|[{,])\s*(?:skip|only|todo):\s*(?:$|(?!(?:false|null|undefined|new|string|boolean|number|\d+)\b|[[{]|\([^)]*\)\s*=>)\S)/;
// Attributes can span lines, so these are counted in the whole file.
const SKIPPED_RUST = /#\[(?:ignore\b|cfg_attr\([^\]]*\bignore\b)/g;
const SILENCED_RUST =
  /#!?\[(?:(?:allow|expect)\(|cfg_attr\([^\]]*\b(?:allow|expect)\()[^\]]*\]/g;
const RUST_ASSERTION = /\b(?:debug_)?assert\w*!\s*\(/g;
const SILENCED =
  /eslint-disable|stylelint-disable|html-validate-disable|\b(?:v8|c8|istanbul) ignore|node:coverage (?:ignore|disable)|\/\*\s*eslint\s|@ts-(ignore|nocheck|expect-error)|#\s*noqa|#\s*type:\s*ignore|nosemgrep|gitleaks:allow|zizmor:\s*ignore|codeql\[|continue-on-error:\s*true/;
// A reason written beside the exception, in the forms the tools themselves accept.
const EXPLAINED =
  /eslint-disable[^\n]* -- \S.{9,}|@ts-expect-error[:\s-]+\S.{9,}|zizmor:\s*ignore\[[^\]]+\]\s*--\s*\S.{9,}/;
const CASE =
  /^\s*(?:await\s+)?(?:(?:it|test)(?:\.each\([^\n]*)?\s*\(|(?:async\s+)?def test_|@Test\b|#\[(?:tokio::)?test(?:\([^\]]*\))?\])/gm;
const ASSERTION =
  /\bassert(?:\.\w+|[A-Z_]\w*)?\s*\(|\bexpect\s*\(|\bself\.assert\w+\(/g;
// Browser scripts that run on their own count failures with a helper and report them in the exit code.
const SCRIPT_CHECK = /\bcheck\w*\s*\(|\bprocess\.exit\s*\(/g;
const BROWSER_SCRIPT = /(^|\/)(e2e|browser|browser_checks)\//;
const TITLE =
  /^\s*(?:await\s+)?(?:it|test)(?:\.each\([^\n]*)?\s*\(\s*(["'`])(.+?)\1|^\s*(?:async\s+)?def (test_\w+)|^\s*#\[(?:tokio::)?test(?:\([^\]]*\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:async\s+)?fn (\w+)/gm;
const REASON = /^Safeguard-Change:[ \t]*(\S.*)$/gim;

const titles = (text) =>
  new Set(
    [...text.matchAll(TITLE)].map((match) => match[2] ?? match[3] ?? match[4]),
  );
/** Code without its comments, so that a commented-out test or assertion no longer counts. */
const live = (text, path) =>
  text
    .replace(/(^|[;{}(,])\s*\/\*[\s\S]*?\*\//gm, "$1")
    .replace(path.endsWith(".py") ? /^\s*#.*$/gm : /^\s*\/\/.*$/gm, "");
const total = (text, pattern) => (text.match(pattern) ?? []).length;

/** Each test's own text, by title, so that a new test cannot hide what another one lost. */
const tests = (text) => {
  const found = [...text.matchAll(TITLE)];
  const parts = new Map();
  found.forEach((match, i) => {
    const title = match[2] ?? match[3] ?? match[4];
    const body = text.slice(match.index, found[i + 1]?.index);
    parts.set(title, (parts.get(title) ?? "") + body);
  });
  return parts;
};
/** A test that starts by leaving, perhaps only on one system. */
const LEAVES = /^[^\n]*\n\s*(?:if\s*\(?.*[):]\s*)?return;?\s*(?:\n|$)/;
/** The lines of the tables that it.each and test.each run. */
const rows = (text) =>
  [
    ...text.matchAll(/\.each\(\s*\[\n([\s\S]*?)\n\s*\]\s*(?:as const)?\s*\)/g),
  ].reduce((sum, match) => sum + total(match[1], /^\s*[[{"'`]/gm), 0);
/** The texts that were not there before, matched one for one and ignoring spacing. */
const without = (now, was) => {
  const left = was.map(tidy);
  return now.filter((text) => {
    const i = left.indexOf(tidy(text));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
};
const extra = (was, now, pattern) =>
  without(now.match(pattern) ?? [], was.match(pattern) ?? []).map(tidy);
const tidy = (text) => text.replace(/\s+/g, " ").trim();

/** The commands and pinned versions in a package.json, or null when it cannot be read. */
function settings(text) {
  try {
    const { scripts, overrides } = JSON.parse(text);
    return { scripts: scripts ?? {}, overrides: overrides ?? {} };
  } catch {
    return null;
  }
}

/** An action moved to another pinned commit, as Dependabot does, and nothing else. */
function only_pins(added, removed) {
  const pin = /^\s*(?:-\s*)?uses:\s*([\w.-]+\/[\w./-]+)@[0-9a-f]{40}\b/;
  const names = (lines) => lines.map((line) => pin.exec(line)?.[1]);
  const before = names(removed);
  const after = names(added);
  return (
    after.length > 0 &&
    after.length === before.length &&
    after.every((name, i) => name !== undefined && name === before[i])
  );
}

/**
 * Compares two versions of a repository. Each change is
 * { path, old_path, status, before, after, added, removed }: whole texts, and the changed lines.
 */
export function find_weakened(changes) {
  const findings = [];
  const report = (path, problem) => findings.push({ path, problem });
  for (const change of changes) {
    const { path, old_path, status, before, after, added, removed } = change;
    // A moved or re-indented line is not new; a second copy of it is.
    const fresh = without(added, removed);
    const was_test = TEST_FILE.test(old_path);
    const still_run = RUN_BY_NAME.test(path) || !RUN_BY_NAME.test(old_path);
    if (was_test && (status === "D" || !TEST_FILE.test(path) || !still_run))
      report(old_path, "test file removed or no longer run");
    else if (was_test || RUST_FILE.test(path)) {
      const [was, now] = [live(before, old_path), live(after, path)];
      const cases = total(was, CASE) - total(now, CASE);
      const count = (text) =>
        total(text, RUST_FILE.test(path) ? RUST_ASSERTION : ASSERTION) +
        (BROWSER_SCRIPT.test(path) ? total(text, SCRIPT_CHECK) : 0);
      const checks = count(was) - count(now);
      const kept = titles(now);
      const old = [...titles(was)];
      const gone = old.filter((title) => !kept.has(title));
      if (cases > 0) report(path, `${cases} fewer test case(s)`);
      else if (checks > 0) report(path, `${checks} fewer assertion(s)`);
      // A rename or two is ordinary; losing most of them means the file was replaced.
      else if (gone.length > 1 && gone.length * 2 > old.length)
        report(path, `most tests replaced, including "${gone[0]}"`);
      else {
        const [mine, theirs] = [tests(was), tests(now)];
        for (const [title, body] of theirs)
          if (LEAVES.test(body) && !LEAVES.test(mine.get(title) ?? ""))
            report(path, `test "${title}" returns at its start`);
        if (rows(was) > rows(now)) report(path, "fewer rows in a test table");
        for (const [title, body] of mine) {
          const lost = theirs.has(title)
            ? count(body) - count(theirs.get(title))
            : 0;
          if (lost > 0)
            report(path, `${lost} fewer assertion(s) in "${title}"`);
          const proof = body.split("\n").filter((line) => count(line) > 0);
          // A renamed test keeps its assertions.
          if (
            !theirs.has(title) &&
            proof.length &&
            !proof.some((line) => now.includes(line.trim()))
          )
            report(path, `test "${title}" removed`);
        }
      }
    }
    if (RUST_FILE.test(path) && status !== "D") {
      const [was, now] = [live(before, old_path), live(after, path)];
      if (total(now, SKIPPED_RUST) > total(was, SKIPPED_RUST))
        report(path, "test skipped");
      if (
        extra(was, now, SILENCED_RUST).some((a) => !/reason = ".{10,}"/.test(a))
      )
        report(path, "check silenced: a new allow or expect attribute");
    } else if (TEST_FILE.test(path))
      for (const line of fresh)
        if (SKIPPED.test(line) || SKIP_OPTION.test(line))
          report(path, `test skipped: ${line.trim()}`);
    if (CODE_FILE.test(path))
      for (const line of fresh)
        if (SILENCED.test(line) && !EXPLAINED.test(line))
          report(path, `check silenced: ${line.trim()}`);
    const guarded =
      change.functional || PROTECTED.some((p) => p.test(old_path) || p.test(path));
    // A new check or config adds protection; the patterns above still read its lines. A new workflow can also ask for
    // write access and publish a passing result, so a person has to see it.
    if ([old_path, path].some((name) => SUPPRESSION.test(name)))
      report(path, "file that hides findings added or changed");
    else if (
      guarded &&
      status !== "A" &&
      !(status === "M" && only_pins(added, removed))
    )
      report(path, status === "D" ? "check removed" : "check changed");
    else if (guarded && status === "A" && /^\.github\/workflows\//.test(path))
      report(path, "workflow added");
    if ([old_path, path].some((name) => CAPABILITY.test(name)))
      report(path, "what the app may do changed");
    if (TAURI_CONFIG.test(path) && status !== "D") {
      const policy = (text) => {
        try {
          return JSON.stringify(JSON.parse(text).app?.security ?? null);
        } catch {
          return text;
        }
      };
      if (policy(before || "{}") !== policy(after))
        report(path, "the app's security settings changed");
    }
    if (/(^|\/)package\.json$/.test(path) && status === "M") {
      const old = settings(before);
      const now = settings(after);
      if (!old || !now) report(path, "not a readable package.json");
      else {
        for (const [name, command] of Object.entries(old.scripts))
          if (now.scripts[name] !== command)
            report(path, `"${name}" command changed or removed`);
        // npm runs these around the command they are named after, or around its own.
        for (const name of Object.keys(now.scripts)) {
          const around = /^(?:pre|post)(.+)$/.exec(name)?.[1];
          const own =
            /^(install|pack|publish|version|test|start|stop|restart)$/;
          if (
            around &&
            !(name in old.scripts) &&
            (around in now.scripts || own.test(around))
          )
            report(path, `"${name}" runs around another command`);
        }
        for (const name of Object.keys(old.overrides))
          if (!(name in now.overrides))
            report(path, `pinned dependency "${name}" removed`);
      }
    }
  }
  return findings;
}

export function stated_reasons(messages) {
  return [...messages.matchAll(REASON)]
    .map((match) => match[1].trim())
    .filter((reason) => reason.length >= 20);
}

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });

export function read_changes(base, head) {
  const from = git("merge-base", base, head).trim();
  const inventory = "docs/PRODUCT_CAPABILITIES.json";
  const mapped = new Set();
  if (git("ls-tree", "--name-only", from, "--", inventory).trim()) {
    for (const cap of JSON.parse(git("show", `${from}:${inventory}`)))
      for (const test of cap.verification) mapped.add(test.path);
  }
  const fields = git("diff", "--name-status", "-M", "-z", from, head).split(
    "\0",
  );
  const changes = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++][0];
    const old_path = fields[i++];
    const path = status === "R" || status === "C" ? fields[i++] : old_path;
    const relevant = [old_path, path].some(
      (p) =>
        [CODE_FILE, SUPPRESSION, CAPABILITY, TAURI_CONFIG, ...PROTECTED].some(
          (q) => q.test(p),
        ) || p.endsWith("package.json"),
    );
    if (!relevant) continue;
    // A submodule has no text of its own.
    const text = (revision, name) =>
      git("cat-file", "-t", `${revision}:${name}`).trim() === "blob"
        ? git("show", `${revision}:${name}`)
        : "";
    const before = status === "A" ? "" : text(from, old_path);
    const after = status === "D" ? "" : text(head, path);
    const lines = { "+": [], "-": [] };
    const paths = [...new Set([old_path, path])];
    const patch = git(
      "diff",
      "--text",
      "-U0",
      "-M",
      from,
      head,
      "--",
      ...paths,
    );
    let in_hunk = false;
    for (const line of patch.split("\n")) {
      if (line.startsWith("diff --git ")) in_hunk = false;
      else if (line.startsWith("@@")) in_hunk = true;
      else if (in_hunk && lines[line[0]]) lines[line[0]].push(line.slice(1));
    }
    changes.push({
      functional: mapped.has(old_path) || mapped.has(path),
      path,
      old_path,
      status,
      before,
      after,
      added: lines["+"],
      removed: lines["-"],
    });
  }
  return changes;
}

function main([base, head = "HEAD"]) {
  if (!base) throw new Error("Usage: check-safeguards.mjs BASE [HEAD]");
  const findings = find_weakened(read_changes(base, head));
  const reasons = stated_reasons(git("log", "--format=%B", `${base}..${head}`));
  const lines = findings.map(({ path, problem }) => `- ${path}: ${problem}`);
  const report = findings.length
    ? [
        "Changes to safeguards:",
        ...lines,
        "",
        reasons.length
          ? "Stated reasons, for the reviewer to judge:"
          : "Undo these, or say why in a commit message line: Safeguard-Change: <reason, at least 20 characters>",
        ...reasons.map((reason) => `- ${reason}`),
      ].join("\n")
    : "No safeguard was weakened.";
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) {
    // Paths and lines come from the pull request, so they are shown as plain text.
    const fence = "`".repeat(8);
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Safeguards\n\n${fence}text\n${report.replaceAll(fence, "")}\n${fence}\n`,
    );
  }
  if (findings.length && !reasons.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main(process.argv.slice(2));
