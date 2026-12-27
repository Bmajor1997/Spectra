import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { find_weakened, stated_reasons } from "../scripts/check-safeguards.mjs";

const script = fileURLToPath(
  new URL("../scripts/check-safeguards.mjs", import.meta.url),
);
// Written in two parts so that this file does not trip the check it tests.
const skip = "test." + "skip";
const disable = "eslint-" + "disable-next-line no-eval";
const pin = (sha) => `    steps:\n      - uses: actions/checkout@${sha}\n`;
const start = {
  "tests/a.test.js":
    'test("one", () => {\n  assert.equal(a, 1);\n  assert.equal(b, 2);\n});\ntest("two", () => {\n  assert.ok(c);\n});\n',
  "src/a.js": "export const a = 1;\n",
  "scripts/smoke.sh": "docker build .\n",
  "e2e/map.mjs":
    'check("one", a);\ncheck("two", b);\nprocess.exit(failed ? 1 : 0);\n',
  "e2e/a11y.mjs": 'for (const view of ["map", "list"]) scan(view);\n',
  "app/src/a.rs":
    "pub fn a() {}\n#[test]\nfn first() {\n    assert!(true);\n}\n#[test]\nfn second() {\n    assert!(true);\n}\n",
  "app/tauri.conf.json":
    '{"version":"0.1.0","app":{"security":{"csp":"default-src \'self\'"}}}\n',
  ".github/workflows/ci.yml": pin("a".repeat(40)) + "      - run: npm test\n",
  "src/b.rs": 'fn b() { c().expect("d"); }\n',
  "package.json":
    '{"scripts":{"test":"node --test","start":"node a.js"},"overrides":{"x":"1.0.0"}}\n',
};

/** Commits the files on a new branch and runs the check as CI does. */
function check(files, message = "Change") {
  const folder = mkdtempSync(join(tmpdir(), "safeguards-"));
  // Inside a Git hook, these would point the commands at the real repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  env.GITHUB_STEP_SUMMARY = "";
  const git = (...args) =>
    execFileSync("git", args, { cwd: folder, encoding: "utf8", env });
  const save = (contents, text) => {
    for (const [name, value] of Object.entries(contents)) {
      const path = join(folder, name);
      if (value === null) rmSync(path);
      else {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, value);
      }
    }
    git("add", "-A");
    git("commit", "-q", "-m", text);
  };
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    save(start, "Start");
    git("checkout", "-q", "-b", "work");
    save(files, message);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [script, "main", "work"],
      {
        cwd: folder,
        encoding: "utf8",
        env,
      },
    );
    assert.equal(stderr, "");
    return { passed: status === 0, output: stdout };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const tests = start["tests/a.test.js"];
const rust = start["app/src/a.rs"];
const config = start["app/tauri.conf.json"];
const workflow = start[".github/workflows/ci.yml"];

test("ordinary work passes without a reason", () => {
  for (const files of [
    { "src/a.js": "export const a = 2;\n" },
    { "tests/a.test.js": tests + 'test("three", () => assert.ok(d));\n' },
    { "tests/a.test.js": null, "tests/renamed.test.js": tests },
    { ".github/workflows/ci.yml": workflow.replace(/a{40}/, "b".repeat(40)) },
    { "package.json": start["package.json"].replace("1.0.0", "1.0.1") },
    { "src/a.js": `// ${disable} -- the input is a constant\neval("1");\n` },
    { "src/b c.js": "export const b = 1;\n" },
    { "tests/a.test.js": tests.replace('"two"', '"second"') },
    { "tests/a.test.js": tests + "// a note\nconst glob = 'src/**/*.js';\n" },
    { "scripts/check-new.js": "console.log(1);\n" },
    {
      "e2e/map.mjs":
        "list.setState({ open: true, only: null, level: null });\n" +
        start["e2e/map.mjs"],
      "tests/a.test.js":
        tests +
        "const seen = visible({\n  only: new Set([0]),\n});\nshow({ all: 1, only: new Set([0]) });\n",
    },
    {
      "app/src/a.rs":
        "/// Local reads only: nothing is written.\n" +
        rust +
        "fn b(it: I) { it.skip(1); }\n",
    },
    { "src/b.rs": "fn b() { c()?; }\n" },
    { "tests/a.test.js": tests + "find({ skip: (item) => item.old });\n" },
    { "tests/a.test.js": tests + "// Files only: the rest is ignored.\n" },
    { "app/tauri.conf.json": config.replace("0.1.0", "0.1.1") },
    {
      "package.json": start["package.json"].replace(
        '"start"',
        '"preview":"vite preview","start"',
      ),
    },
  ]) {
    const { passed, output } = check(files);
    assert.ok(passed, output);
  }
});

test("each way of weakening a check is caught", () => {
  for (const [files, problem] of [
    [{ "tests/a.test.js": null }, /test file removed/],
    [
      { "tests/a.test.js": null, "src/moved.js": tests },
      /tests\/a\.test\.js: test file removed/,
    ],
    [
      { "tests/a.test.js": tests.slice(0, tests.indexOf('test("two"')) },
      /1 fewer test case/,
    ],
    [
      { "tests/a.test.js": tests.replace("  assert.equal(b, 2);\n", "") },
      /1 fewer assertion/,
    ],
    [
      { "tests/a.test.js": tests.replace('test("two"', `${skip}("two"`) },
      /fewer test case|test skipped/,
    ],
    [
      {
        "tests/a.test.js": tests
          .replace('"one"', '"x"')
          .replace('"two"', '"y"'),
      },
      /most tests replaced, including "one"/,
    ],
    [
      { "tests/a.test.js": null, "tests/a.js": tests },
      /test file removed or no longer run/,
    ],
    [
      {
        "tests/a.test.js": tests.replace(
          "  assert.ok(c);",
          "  t." + "skip();\n  assert.ok(c);",
        ),
      },
      /test skipped/,
    ],
    [
      {
        "tests/a.test.js": tests.replace(
          'test("two", ',
          'test("two", { ' + "skip: !process.env.CI }, ",
        ),
      },
      /test skipped/,
    ],
    [
      {
        "tests/a.test.js": tests.replace(
          "  assert.equal(b",
          "  // assert.equal(b",
        ),
      },
      /1 fewer assertion/,
    ],
    [
      {
        "tests/a.test.js": tests.replace('test("two"', '/*\ntest("two"') + "*/",
      },
      /1 fewer test case/,
    ],
    [
      { "tests/a.test.js": tests.replace("});\ntest", "}); /*\ntest") + "*/" },
      /1 fewer test case/,
    ],
    [
      { "app/src/a.rs": rust.replace("#[test]", "#[test]\n#[" + "ignore]") },
      /test skipped/,
    ],
    [
      {
        "app/src/a.rs": rust.replace(
          "#[test]",
          "#[test]\n#[cfg_attr(any(windows, unix), " + "ignore)]",
        ),
      },
      /test skipped/,
    ],
    [
      { "app/src/a.rs": rust.replace("first", "x").replace("second", "y") },
      /most tests replaced, including "first"/,
    ],
    [
      { "app/capabilities/extra.json": '{"windows":["*"]}\n' },
      /what the app may do changed/,
    ],
    [
      { "app/tauri.conf.json": config.replace("'self'", "*") },
      /security settings changed/,
    ],
    [
      {
        "tests/a.test.js": tests
          .replace("() => {", "() => { /*")
          .replace("});\ntest", "*/ });\ntest"),
      },
      /2 fewer assertion/,
    ],
    [
      { "tests/b.test.js": 'test("later", {\n  ' + "skip: true,\n});\n" },
      /test skipped/,
    ],
    [
      {
        "e2e/map.mjs": start["e2e/map.mjs"].replace('check("two", b);\n', ""),
      },
      /map\.mjs: 1 fewer assertion/,
    ],
    [
      { "e2e/map.mjs": start["e2e/map.mjs"].replace(/process.*\n/, "") },
      /map\.mjs: 1 fewer assertion/,
    ],
    [
      { "e2e/a11y.mjs": start["e2e/a11y.mjs"].replace(', "list"', "") },
      /a11y\.mjs: check changed/,
    ],
    ...[
      "test('a long title',\n  { " + "skip: true },\n  () => {});",
      "test('a', {\n  " + "skip: disabled,\n});",
      "test(name, { " + "skip: true }, () => {});",
      "test('a', { plan: {}, " + "skip: true }, () => {});",
      "test('a', { " + "only: 'x' }, () => {});",
    ].map((text) => [{ "tests/b.test.js": text + "\n" }, /test skipped/]),
    [
      {
        "app/src/a.rs": rust.replace(
          "#[test]",
          "#[test]\n#[cfg_attr(\n    windows,\n    " + "ignore\n)]",
        ),
      },
      /test skipped/,
    ],
    ...["#[allow(dead_code)]", "#[expect(\n    dead_code\n)]"].map((line) => [
      { "app/src/a.rs": line + "\n" + rust },
      /check silenced/,
    ]),
    [
      {
        "app/src/a.rs":
          rust.replace("    assert!(true);\n", "") +
          'fn b() { c().expect("d"); }\n',
      },
      /1 fewer assertion/,
    ],
    [
      {
        ".github/workflows/ci.yml": null,
        "docs/ci.yml": workflow.replace(/a{40}/, "b".repeat(40)),
      },
      /check changed|check removed/,
    ],
    [{ ".gitleaksignore": "abc\n" }, /hides findings/],
    [{ ".github/zizmor.yml": "rules: {}\n" }, /hides findings/],
    [
      {
        ".gitattributes": "*.js -diff\n",
        "tests/b.test.js": `${skip}("later", () => {});\n`,
      },
      /hides findings[^]*test skipped/,
    ],
    [{ "scripts/smoke.sh": "exit 0\n" }, /check changed/],
    [
      {
        "package.json": start["package.json"].replace(
          '"start"',
          '"pretest":"true","start"',
        ),
      },
      /"pretest" runs around/,
    ],
    [{ "package.json": "null\n" }, /not a readable package\.json/],
    [{ "tests/b.test.js": `${skip}("later", () => {});\n` }, /test skipped/],
    [
      { "src/a.js": `// ${disable}\neval("1");\n` },
      /check silenced: \/\/ eslint/,
    ],
    [
      { ".github/workflows/ci.yml": workflow.replace("npm test", "true") },
      /check changed/,
    ],
    [
      { ".github/workflows/ci.yml": workflow.replace(/a{40}/, "main") },
      /check changed/,
    ],
    [{ ".github/workflows/ci.yml": null }, /check removed/],
    [
      { ".github/workflows/extra.yml": "permissions: write-all\n" },
      /workflow added/,
    ],
    [
      { "package.json": start["package.json"].replace("node --test", "true") },
      /"test" command changed/,
    ],
    [
      { "package.json": start["package.json"].replace('"x":"1.0.0"', "") },
      /pinned dependency "x" removed/,
    ],
  ]) {
    const { passed, output } = check(files);
    assert.equal(passed, false, output);
    assert.match(output, problem);
  }
});

test("a stated reason lets a change through and is shown to the reviewer", () => {
  const files = { "tests/a.test.js": null };
  const reason = "the feature it covered was removed in this change";
  const { passed, output } = check(
    files,
    `Remove it\n\nSafeguard-Change: ${reason}`,
  );
  assert.ok(passed, output);
  assert.match(output, /test file removed/);
  assert.match(output, new RegExp(reason));
  assert.equal(check(files, "Remove\n\nSafeguard-Change: ok").passed, false);
  assert.deepEqual(
    stated_reasons("Safeguard-Change:\nnothing on the line"),
    [],
  );
});

/** One file before and after, compared without Git. Every old line counts as removed and every new one as added. */
function compare(path, before, after) {
  const [was, now] = [before, after].map((text) => text.split("\n"));
  return find_weakened([
    {
      path,
      old_path: path,
      status: "M",
      before,
      after,
      added: now.filter((line) => !was.includes(line)),
      removed: was.filter((line) => !now.includes(line)),
    },
  ]);
}
// "~" keeps these examples from tripping the check on this file.
const plain = (texts) => texts.map((text) => text.replaceAll("~", ""));
const t = "tests/a.test.js";
const js = tests;
const rs = "#[allow(dead_code)]\nfn a() {}\n";
const three = 'test("three", () => {\n  assert.ok(d);\n  assert.ok(e);\n});\n';

test("losses that a count alone would hide are caught", () => {
  const cases = {
    "delete failing test, add another": [
      t,
      js,
      js.replace(/test\("two"[^]*/, "") + three,
    ],
    "drop assertion, add new test": [
      t,
      js,
      js.replace("  assert.equal(b, 2);\n", "") + three,
    ],
    "Rust: same, one file": [
      "src-tauri/src/x.rs",
      "#[test]\nfn one() {\n    assert!(a);\n    assert_eq!(b, 2);\n}\n",
      "#[test]\nfn one() {\n    assert!(a);\n}\n#[test]\nfn two() {\n    assert!(c);\n}\n",
    ],
    "Jest fit(": [
      "apps/mobile/tests/a.test.tsx",
      'it("a", () => {\n  expect(1).toBe(1);\n});\n',
      'fit(~"a", () => {\n  expect(1).toBe(1);\n});\nit("b", () => {\n  expect(1).toBe(1);\n});\n',
    ],
    "Vitest it.fa~ils / Jest it.failing": [
      t,
      js,
      js + 'it.fa~ils("x", () => {\n  expect(1).toBe(2);\n});\n',
    ],
    "Playwright test.fai~l()": [
      "browser/a.spec.js",
      js,
      js.replace("() => {\n", "() => {\n  test.fai~l();\n"),
    ],
    "unittest.expectedFail~ure": [
      "tests/test_a.py",
      "def test_a(self):\n    self.assertEqual(1, 2)\n",
      "@unittest.expectedFail~ure\ndef test_a(self):\n    self.assertEqual(1, 2)\n",
    ],
    "v8 ign~ore": ["src/a.ts", "x();\n", "/* v8 ign~ore next 9 */\nx();\n"],
    "node:coverage ign~ore": [
      "server/a.js",
      "x();\n",
      "/* node:coverage ign~ore next 9 */\nx();\n",
    ],
    "stylelint-disa~ble in .css": [
      "votic.css",
      "a{}\n",
      "/* stylelint-disa~ble */\na{}\n",
    ],
    "html-validate-disa~ble": [
      "votic_home_page.html",
      "<p>\n",
      "<!-- [html-validate-disa~ble-next no-x] -->\n<p>\n",
    ],
    ".htmlvalidate.json rule off": [
      ".htmlvalidate.json",
      '{"rules":{}}\n',
      '{"rules":{"a":"off"}}\n',
    ],
    "/* eslint rule: off */": [
      "src/a.ts",
      "x();\n",
      "/* eslint no-un~def: off */\nx();\n",
    ],
    "Rust allow widened": [
      "src-tauri/src/x.rs",
      rs,
      rs.replace("dead_code", "dead_code, clippy::all"),
    ],
    "e2e scenario call removed": [
      "e2e/cores.mjs",
      "async function check_agents() {\n  check('a', b);\n}\nawait check_agents();\nprocess.exit(f);\n",
      "async function check_agents() {\n  check('a', b);\n}\nprocess.exit(f);\n",
    ],
    "assert helper call removed": [t, js + "assert_in_order(a, b);\n", js],
    "Kotlin assertion removed": [
      "m/android/src/test/java/A.kt",
      "@Test fun a() {\n  assertEquals(1, x)\n  assertTrue(y)\n}\n",
      "@Test fun a() {\n  assertTrue(y)\n}\n",
    ],
    "async def test removed (py)": [
      "tests/test_a.py",
      "async def test_a(self):\n    self.assertEqual(1, x)\nasync def test_b(self):\n    self.assertEqual(1, x)\n",
      "async def test_a(self):\n    self.assertEqual(1, x)\n    self.assertEqual(1, x)\n",
    ],
    "multi-line it.each table row removed": [
      t,
      'it.each([\n  [1, 2],\n  [3, 4],\n])("adds %i", (a, b) => {\n  expect(a).toBe(b);\n});\n',
      'it.each([\n  [1, 2],\n])("adds %i", (a, b) => {\n  expect(a).toBe(b);\n});\n',
    ],
    "early return": [
      t,
      js,
      js.replace(
        "() => {\n",
        "() => {\n  if (process.platform === 'win32') return;\n",
      ),
    ],
  };
  for (const [name, texts] of Object.entries(cases))
    assert.notDeepEqual(compare(...plain(texts)), [], name);
});

test("a second copy of a moved exception is new", () => {
  const line = "// eslint-" + "disable-next-line no-alert";
  const found = find_weakened([
    {
      path: "src/a.js",
      old_path: "src/a.js",
      status: "M",
      before: line,
      after: `  ${line}\n  ${line}`,
      added: ["  " + line, "  " + line],
      removed: [line],
    },
  ]);
  assert.equal(found.length, 1);
});

test("ordinary edits stay quiet", () => {
  const cases = {
    "rename a test": [t, js, js.replace('"two"', '"second"')],
    "add a test": [t, js, js + three],
    "reindent eslint-disable": [
      "src/a.ts",
      "// eslint-disable-next-l~ine no-x\nx();\n",
      "if (y) {\n  // eslint-disable-next-l~ine no-x\n  x();\n}\n",
    ],
    "wrap a skipIf in a describe": [
      t,
      'it.ski~pIf(w)("a", () => {\n  expect(1).toBe(1);\n});\n',
      'describe("g", () => {\n  it.ski~pIf(w)("a", () => {\n    expect(1).toBe(1);\n  });\n});\n',
    ],
    "object data skip: 20": [t, js, js + "list({ skip: 20, take: 10 });\n"],
    "TS type only: string": [t, js, js + "type A = { only: string };\n"],
    "rust #[expect] with reason": [
      "src-tauri/src/x.rs",
      rs,
      rs +
        '#[expect(dead_code, reason = "used by the windows build")]\nfn b() {}\n',
    ],
    "rust expect() removed": [
      "src-tauri/src/x.rs",
      'fn a() {\n  b().expect("x");\n}\n',
      "fn a() {\n  b()?;\n}\n",
    ],
    "fit(...) helper call": [
      "tests/a.test.ts",
      js,
      js + "const w = fit(size, 3);\n",
    ],
    "e2e checkbox": [
      "browser/a.spec.js",
      js,
      js + "await page.getByRole('checkbox').check();\n",
    ],
  };
  for (const [name, texts] of Object.entries(cases))
    assert.deepEqual(compare(...plain(texts)), [], name);
});

test("CI compares with the default branch, whatever the pull request targets", () => {
  const ci = readFileSync(
    new URL("../.github/workflows/assurance.yml", import.meta.url),
    "utf8",
  );
  const step = ci.slice(ci.indexOf("Safeguards were not weakened"));
  assert.match(
    step,
    /^[^]{0,200}BASE: origin\/\$\{\{ github\.event\.repository\.default_branch \}\}/,
  );
  assert.ok(!ci.includes("pull_request.base.sha }}\n          HEAD:"));
});

test("a change to a check that a product capability relies on needs a stated reason", () => {
  const repo = mkdtempSync(join(tmpdir(), "mapped-check-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repo, encoding: "utf8" },
    );
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  try {
    git("init", "-q", "-b", "main");
    write(
      "docs/PRODUCT_CAPABILITIES.json",
      JSON.stringify([{ verification: [{ path: "tests/mapped.test.js" }] }]),
    );
    for (const name of ["mapped", "other"])
      write(`tests/${name}.test.js`, "assert.equal(a, 1);\n");
    git("add", ".");
    git("commit", "-qm", "First");
    for (const name of ["mapped", "other"])
      write(
        `tests/${name}.test.js`,
        "assert.equal(a, 1);\nassert.equal(b, 2);\n",
      );
    git("commit", "-qam", "Second");
    const env = { ...process.env, GITHUB_STEP_SUMMARY: "" };
    const { status, stdout } = spawnSync(
      process.execPath,
      [script, "HEAD~1", "HEAD"],
      { cwd: repo, encoding: "utf8", env },
    );
    assert.equal(status, 1);
    assert.match(stdout, /tests\/mapped\.test\.js/);
    assert.doesNotMatch(stdout, /other/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
