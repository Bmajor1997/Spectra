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
import { stated_reasons } from "../scripts/check-safeguards.mjs";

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
