// Lists what the product really offers (screens, endpoints, commands, stored tables, native modules) and compares it with
// docs/PRODUCT_SURFACES.json, then looks for production code that seems unfinished.
//
//   node scripts/check-surfaces.mjs [--root FOLDER]     writes functional-surfaces.json
//
// "broken" is certain: a request, command or navigation that leads nowhere, or a listed surface that is gone. Everything
// under "candidates" is a hint for a person. scripts/check_evidence.py decides what stops a merge.
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LIST = "docs/PRODUCT_SURFACES.json";
const CLASSES = [
  "established critical capability",
  "sub-capability",
  "existing verification coverage",
  "missing implementation",
  "missing verification",
  "ambiguous, owner to decide",
  "intentionally deferred",
  "design only",
  "noncritical",
];
const TEST =
  /(^|\/)(tests?|__tests__|e2e|fixtures?|dev|node_modules|code_checks)\/|\.(test|spec)\.\w+$|\.d\.ts$/;
const CODE = /\.(js|mjs|cjs|ts|tsx|jsx)$/;
const SAMPLE = /(^|[/_-])(mocks?|fixtures?|samples?|demo|fake)([/._-]|$)/i;
const UNFINISHED =
  /\b(not (yet )?implemented|unimplemented|placeholder|coming soon)\b/i;
const NAVIGATE = new Set(["push", "replace", "navigate", "dismissTo"]);
const CONTROL = /^(button|a|Button|Pressable|Link|Touchable\w*|Switch)$/;
// A hidden failure matters when something was meant to be kept or sent. Best-effort work, such as a haptic, may fail.
const KEEPS =
  /^(save|write|store|delete|remove|update|create|send|submit|sync|put|persist|import|upload|publish|restore)/i;

/** The parser the repository's own lint already uses. */
function find_parser(root, folders) {
  for (const folder of folders)
    for (const name of ["@typescript-eslint/parser", "espree"]) {
      const load = createRequire(resolve(root, folder, "package.json"));
      try {
        const parser = load(name);
        return (text, path) =>
          name === "espree"
            ? parser.parse(text, {
                ecmaVersion: "latest",
                sourceType: "module",
                range: true,
                loc: true,
                comment: true,
                ecmaFeatures: { jsx: true },
              })
            : parser.parse(text, {
                range: true,
                loc: true,
                comment: true,
                ecmaFeatures: { jsx: /x$/.test(path) },
              });
      } catch (error) {
        if (error.code !== "MODULE_NOT_FOUND") throw error;
      }
    }
  throw new Error("No parser found. Install the repository's dependencies.");
}

function files_in(root, path) {
  const full = join(root, path);
  if (statSync(full).isFile()) return [path];
  return readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    const inner = join(path, entry.name);
    if (entry.isDirectory())
      return entry.name === "node_modules" ? [] : files_in(root, inner);
    return [inner];
  });
}

function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parents);
  for (const [key, value] of Object.entries(node)) {
    if (["parent", "comments", "tokens", "loc", "range"].includes(key))
      continue;
    for (const child of Array.isArray(value) ? value : [value])
      if (child && typeof child === "object")
        walk(child, visit, [...parents, node]);
  }
}

/** The fixed start of a string, and whether anything unknown follows. */
function fixed(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string")
    return { text: node.value, whole: true };
  if (node.type === "TemplateLiteral")
    return {
      text: node.quasis[0].value.cooked,
      whole: node.expressions.length === 0,
    };
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = fixed(node.left);
    return left && { text: left.text, whole: false };
  }
  if (
    ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"].includes(
      node.type,
    )
  )
    return fixed(node.expression);
  return null;
}
/** Every value an expression can take, as far as its text shows. */
const values = (node) =>
  node?.type === "ConditionalExpression"
    ? [...values(node.consequent), ...values(node.alternate)]
    : node?.type === "LogicalExpression"
      ? [...values(node.left), ...values(node.right)]
      : [fixed(node)].filter(Boolean);
const property = (node, name) =>
  node?.type === "ObjectExpression"
    ? node.properties.find((p) => (p.key?.name ?? p.key?.value) === name)?.value
    : undefined;
const is_function = (node) =>
  ["ArrowFunctionExpression", "FunctionExpression"].includes(node?.type);

/** Screens as the router names them: groups such as (tabs) and index leave no trace in the address. */
function screens_in(root, folder) {
  return files_in(root, folder)
    .filter(
      (path) =>
        CODE.test(path) &&
        !TEST.test(path) &&
        !/^[_+]/.test(basename(path)) &&
        !/\/_/.test(path),
    )
    .map((path) => {
      const parts = path
        .slice(folder.length + 1)
        .replace(CODE, "")
        .split("/")
        .filter((part) => !/^\(.*\)$/.test(part));
      if (parts.at(-1) === "index") parts.pop();
      return { address: `/${parts.join("/")}`, path };
    });
}
const address = (text) =>
  text
    .split(/[?#]/)[0]
    .replace(/\/\([^)]*\)/g, "")
    .replace(/(.)\/$/, "$1") || "/";
/** A part in brackets stands for any one part of an address. */
const same_screen = (screen, wanted) => {
  const parts = screen.split("/"),
    asked = wanted.split("/");
  return (
    parts.length === asked.length &&
    parts.every((part, i) =>
      /^\[.+\]$/.test(part) ? asked[i] !== "" : part === asked[i],
    )
  );
};

/** Code that may be unfinished. Each rule reads the structure of the code, and a comment that explains it is enough. */
export function inspect(path, tree, text) {
  const found = [];
  const add = (rule, node) =>
    found.push({
      rule,
      path,
      line: node.loc.start.line,
      text: text
        .slice(...node.range)
        .replace(/\s+/g, " ")
        .slice(0, 120),
    });
  const explained = (node) =>
    tree.comments?.some(
      (c) =>
        c.range[0] >= node.range[0] &&
        c.range[1] <= node.range[1] &&
        c.value.trim().length > 10,
    );
  const nothing = (body) =>
    body.type === "BlockStatement"
      ? body.body.length === 0
      : (body.type === "Identifier" && body.name === "undefined") ||
        (body.type === "UnaryExpression" &&
          body.operator === "void" &&
          body.argument.type === "Literal");
  const says_success = (node) => {
    let hit = false;
    walk(node, (n) => {
      if (
        n.type === "Property" &&
        /^(ok|success|saved)$/.test(n.key.name ?? n.key.value) &&
        n.value.value === true
      )
        hit = true;
    });
    return hit;
  };
  walk(tree, (node, parents) => {
    if (
      node.type === "JSXAttribute" &&
      /^on(_[a-z]|[A-Z])/.test(node.name.name) &&
      node.value?.type === "JSXExpressionContainer"
    ) {
      const handler = node.value.expression;
      if (is_function(handler) && nothing(handler.body) && !explained(handler))
        add("handler does nothing", node);
    }
    if (
      node.type === "CallExpression" &&
      node.callee.property?.name === "addEventListener" &&
      is_function(node.arguments[1]) &&
      nothing(node.arguments[1].body) &&
      !explained(node.arguments[1])
    )
      add("handler does nothing", node);
    if (
      node.type === "ThrowStatement" &&
      UNFINISHED.test(fixed(node.argument?.arguments?.[0])?.text ?? "")
    )
      add("not implemented", node);
    if (node.type === "CatchClause") {
      if (nothing(node.body) && !explained(node.body))
        add("failure is hidden", node);
      if (says_success(node.body)) add("failure is reported as success", node);
    }
    if (
      node.type === "CallExpression" &&
      node.callee.property?.name === "catch" &&
      is_function(node.arguments[0])
    ) {
      const handler = node.arguments[0];
      let call = node.callee.object;
      let keeps = false;
      while (call) {
        const name = call.callee?.property?.name ?? call.callee?.name;
        if (KEEPS.test(name ?? "")) keeps = true;
        call = call.callee?.object;
      }
      if (keeps && nothing(handler.body) && !explained(handler))
        add("failure is hidden", node);
      if (says_success(handler.body))
        add("failure is reported as success", node);
    }
    if (
      node.type === "JSXOpeningElement" &&
      CONTROL.test(node.name.name ?? "")
    ) {
      const names = node.attributes.map((a) => a.name?.name ?? "...");
      const acts = names.some((name) =>
        /^on(_[a-z]|[A-Z])|^\.\.\.$|^(href|type|disabled|asChild|action|ref)$/.test(
          name,
        ),
      );
      const inside_link = parents.some(
        (p) =>
          p.type === "JSXElement" &&
          p.openingElement.attributes.some((a) => a.name?.name === "asChild"),
      );
      if (!acts && !inside_link) add("control without an action", node);
    }
    if (node.type === "ImportDeclaration" && SAMPLE.test(node.source.value))
      add("sample data in the product", node);
  });
  return found;
}

const PRESENCE =
  /^(toBeTruthy|toBeDefined|toBeVisible|toBeOnTheScreen|toBeInTheDocument|toBeAttached|not|resolves|rejects|soft|poll)$/;
const ACTS =
  /press|click|tap|type|fill|submit|fire|change|act|select|check|goto|save|send|run|start|open|read|load|call/i;

/** Checks that count as proof but may prove little: they only look that something is shown, or replace what they should prove. */
export function inspect_checks(root, parse, capabilities) {
  const found = [];
  for (const cap of capabilities)
    for (const { path, case: title } of cap.verification) {
      if (!CODE.test(path)) continue;
      const text = readFileSync(join(root, path), "utf8");
      const tree = parse(text, path);
      let body;
      const add = (rule) => {
        if (!found.some((item) => item.rule === rule && item.text === title))
          found.push({
            rule,
            path,
            line: body?.loc.start.line ?? 1,
            text: title,
          });
      };
      walk(tree, (node) => {
        if (node.type !== "CallExpression") return;
        if (
          is_function(node.arguments.at(-1)) &&
          fixed(node.arguments[0])?.text === title
        )
          body = node.arguments.at(-1);
        const of_module =
          node.callee.property?.name === "mock" &&
          /^(jest|vi)$/.test(node.callee.object?.name);
        const name = of_module ? fixed(node.arguments[0])?.text : undefined;
        if (
          name?.startsWith(".") &&
          cap.implementation.some(
            (file) =>
              file.replace(CODE, "") ===
              join(dirname(path), name).replace(CODE, ""),
          )
        )
          add("check replaces the code it should prove");
      });
      if (!body) continue;
      const matchers = [];
      let acts = false;
      walk(body, (node) => {
        if (node.type !== "CallExpression") return;
        const name = node.callee.property?.name ?? node.callee.name ?? "";
        let start = node.callee.object;
        while (start && start.callee?.name !== "expect")
          start = start.object ?? start.callee?.object;
        if (start) matchers.push(name);
        else if (ACTS.test(name)) acts = true;
      });
      if (
        matchers.length &&
        !acts &&
        matchers.every((name) => PRESENCE.test(name))
      )
        add("check only looks that something is shown");
    }
  return found;
}

/** Whether this address decides which code answers: a key in a table of routes, or a branch that is taken for it. */
function routes(node, parents) {
  const line = [...parents, node];
  if (parents.at(-1)?.type === "Property" && parents.at(-1).key === node)
    return true;
  const at = line.findLastIndex((n) => n.type === "IfStatement");
  const branch = line[at];
  if (at < 0 || line[at + 1] !== branch.test) return false;
  const inside = line.slice(at + 1);
  const only =
    branch.consequent.type === "BlockStatement" &&
    branch.consequent.body.length === 1
      ? branch.consequent.body[0]
      : branch.consequent;
  // A branch that only refuses a request does not answer it.
  return (
    only.type !== "ThrowStatement" &&
    !inside.some(
      (n) =>
        n.type === "ConditionalExpression" ||
        n.operator === "!" ||
        n.operator === "!==" ||
        n.operator === "!=",
    )
  );
}

/** Everything the product offers, and everything its own code asks for. */
export async function discover(root, config, capabilities = []) {
  const parse = find_parser(root, config.parser ?? ["."]);
  const cache = new Map();
  const read = (path) => {
    if (!cache.has(path)) {
      const text = readFileSync(join(root, path), "utf8");
      cache.set(path, { text, tree: parse(text, path) });
    }
    return cache.get(path);
  };
  const code = (paths = []) => [
    ...new Set(
      paths
        .flatMap((path) => files_in(root, path))
        .filter((path) => CODE.test(path) && !TEST.test(path)),
    ),
  ];
  const surfaces = new Set();
  const broken = [];
  const candidates = [];
  const strings = (path, visit) =>
    walk(read(path).tree, (node, parents) => {
      const value = ["Literal", "TemplateLiteral"].includes(node.type)
        ? fixed(node)
        : null;
      if (value) visit(value, node, parents);
    });

  // Requests and the endpoints that answer them
  const endpoints = new Set();
  const asked = new Map();
  const mentioned_names = new Set();
  for (const path of code(config.endpoints))
    strings(path, ({ text, whole }, node, parents) => {
      const match = /^(?:[A-Z]+ )?(\/api\/[\w./-]+)$/.exec(text);
      if (match && whole && routes(node, parents)) endpoints.add(match[1]);
    });
  const ask = (text, whole, path, node) => {
    const name = text.split("?")[0];
    asked.set(name, {
      path,
      line: node.loc.start.line,
      whole: whole || text.includes("?"),
    });
  };
  for (const path of code(config.requests?.files)) {
    strings(path, ({ text, whole }, node) => {
      if (/^\/api\/[\w-]/.test(text)) ask(text, whole, path, node);
      if (whole) mentioned_names.add(`/api/${text.split("?")[0]}`);
    });
    if (config.requests.call) {
      // A form in the page's own HTML names its endpoint. The HTML is built from many small pieces of text.
      const { text, tree } = read(path);
      for (const { index, 1: name } of text.matchAll(/data-form="([\w/-]+)"/g))
        ask(`/api/${name}`, true, path, {
          loc: { start: { line: text.slice(0, index).split("\n").length } },
        });
      walk(tree, (node) => {
        if (
          node.type === "CallExpression" &&
          node.callee.name === config.requests.call
        )
          for (const value of values(node.arguments[0]))
            ask(`/api/${value.text}`, value.whole, path, node);
      });
    }
  }
  const answers = (name, whole) =>
    [...endpoints].some(
      (e) =>
        e === name ||
        (e.endsWith("/") && name.startsWith(e)) ||
        (!whole && e.startsWith(name)),
    );
  for (const [name, { path, line, whole }] of asked)
    if (!answers(name, whole))
      broken.push({ problem: "request without an endpoint", name, path, line });
  for (const name of endpoints) {
    surfaces.add(`endpoint:${name}`);
    const used = [...asked].some(
      ([a, { whole }]) =>
        a === name ||
        (name.endsWith("/") && a.startsWith(name)) ||
        (!whole && name.startsWith(a)),
    );
    if (asked.size && !used && !mentioned_names.has(name))
      candidates.push({ rule: "endpoint the app never asks", text: name });
  }

  // Named actions and views that one general endpoint runs
  for (const {
    kind,
    file,
    object,
    used_in,
    keys,
    table,
    attribute,
  } of config.objects ?? []) {
    // Loading the module gives the real names, including the ones it works out itself.
    const module = await import(pathToFileURL(resolve(root, file)).href);
    const names = new Set(Object.keys(module[object]));
    const wanted = new Map();
    for (const path of code(used_in)) {
      const { text, tree } = read(path);
      // The page may name one in its own HTML, or keep a table of the ones it shows.
      if (attribute)
        for (const { index, 1: name } of text.matchAll(/([\w-]+="[\w-]+)"/g)) {
          const [key, value] = name.split('="');
          if (key === attribute)
            wanted.set(value, [
              path,
              {
                loc: {
                  start: { line: text.slice(0, index).split("\n").length },
                },
              },
            ]);
        }
      walk(tree, (node) => {
        if (
          table &&
          node.type === "VariableDeclarator" &&
          node.id.name === table
        )
          walk(node.init, (item) => {
            if (item.type === "Property")
              for (const value of values(item.value))
                if (value.whole) wanted.set(value.text, [path, item]);
          });
        if (
          node.type === "Property" &&
          keys.includes(node.key.name ?? node.key.value)
        )
          for (const value of values(node.value))
            if (value.whole) wanted.set(value.text, [path, node]);
      });
    }
    // The page may also send one by its address.
    for (const [address, { path, line, whole }] of asked)
      if (whole && address.startsWith(`/api/${kind}/`))
        wanted.set(address.slice(`/api/${kind}/`.length), [
          path,
          { loc: { start: { line } } },
        ]);
    for (const name of names) {
      surfaces.add(`${kind}:${name}`);
      if (used_in.length && !wanted.has(name))
        candidates.push({
          rule: `${kind} no ${table ? "page" : "form"} names`,
          text: name,
        });
    }
    for (const [name, [path, node]] of wanted)
      if (!names.has(name))
        broken.push({
          problem: `${kind} that does not exist`,
          name,
          path,
          line: node.loc.start.line,
        });
  }

  // Desktop commands
  if (config.commands) {
    const native = readFileSync(join(root, config.commands.handler), "utf8");
    const listed = /generate_handler!\[([\s\S]*?)\]/.exec(native)[1];
    const commands = new Set(
      listed
        .replace(/\/\/.*$/gm, "")
        .split(",")
        .map((item) => item.trim().split("::").at(-1).trim())
        .filter(Boolean),
    );
    const called = new Set();
    for (const path of code(config.commands.callers)) {
      // A helper may pass the name on, so any mention of it counts as a use.
      strings(path, ({ text, whole }) => whole && called.add(text));
      walk(read(path).tree, (node) => {
        if (
          node.type !== "CallExpression" ||
          (node.callee.name ?? node.callee.property?.name) !== "invoke"
        )
          return;
        for (const { text, whole } of values(node.arguments[0])) {
          if (!whole || text.startsWith("plugin:")) continue;
          if (!commands.has(text))
            broken.push({
              problem: "command that does not exist",
              name: text,
              path,
              line: node.loc.start.line,
            });
        }
      });
    }
    for (const name of commands) {
      surfaces.add(`command:${name}`);
      if (!called.has(name))
        candidates.push({ rule: "command the app never calls", text: name });
    }
  }

  // Screens and the ways to reach them
  if (config.screens) {
    const screens = screens_in(root, config.screens);
    const mentioned = new Set();
    for (const path of code(config.source)) {
      strings(path, ({ text }) => {
        if (/^\/[\w([]?/.test(text)) mentioned.add(address(text));
      });
      walk(read(path).tree, (node) => {
        let target;
        if (
          node.type === "CallExpression" &&
          NAVIGATE.has(node.callee.property?.name) &&
          /router|navigation/i.test(node.callee.object?.name ?? "")
        )
          target = node.arguments[0];
        else if (node.type === "JSXAttribute" && node.name.name === "href")
          target = node.value?.expression ?? node.value;
        if (!target) return;
        for (const { text, whole } of values(
          property(target, "pathname") ?? target,
        )) {
          if (!whole || !text.startsWith("/")) continue;
          if (!screens.some((s) => same_screen(s.address, address(text))))
            broken.push({
              problem: "navigation to a missing screen",
              name: text,
              path,
              line: node.loc.start.line,
            });
        }
      });
    }
    for (const { address: name, path } of screens) {
      surfaces.add(`screen:${name}`);
      const tab = /\(tabs\)\/[^/]+$/.test(path);
      const reached = [...mentioned].some(
        (m) => m === name || same_screen(name, m),
      );
      if (name !== "/" && !tab && !reached)
        candidates.push({ rule: "screen nothing opens", text: name, path });
    }
  }

  // Stored tables and native modules
  for (const path of code(config.tables))
    for (const [, name] of read(path).text.matchAll(
      /CREATE TABLE(?: IF NOT EXISTS)? ["`]?(\w+)/gi,
    ))
      surfaces.add(`table:${name}`);
  for (const folder of config.native ?? [])
    for (const entry of readdirSync(join(root, folder), {
      withFileTypes: true,
    }))
      if (entry.isDirectory()) surfaces.add(`native:${entry.name}`);

  for (const path of code(config.source))
    candidates.push(...inspect(path, read(path).tree, read(path).text));
  candidates.push(...inspect_checks(root, parse, capabilities));
  return { surfaces: [...surfaces].sort(), broken, candidates };
}

/** Compares what was found with the reviewed list. */
export function compare(found, list, capabilities) {
  const problems = [];
  const listed = new Map();
  const known = new Set(capabilities);
  for (const group of list.groups) {
    if (!CLASSES.includes(group.class))
      problems.push(`Unknown class ${group.class}`);
    if (
      group.class === CLASSES[0] || group.class === CLASSES[1]
        ? !known.has(group.capability)
        : !(group.reason?.length > 20)
    )
      problems.push(
        `${group.surfaces[0]}: name its capability, or a reason why it has none`,
      );
    for (const name of group.surfaces) {
      if (listed.has(name)) problems.push(`${name} is listed twice`);
      listed.set(name, group);
    }
  }
  const real = new Set(found.surfaces);
  const broken = [...found.broken];
  for (const [name, group] of listed)
    if (!real.has(name))
      broken.push({
        problem: "listed surface is gone",
        name,
        capability: group.capability,
      });
  const same = (entry, item) =>
    entry.rule === item.rule &&
    entry.text === item.text &&
    (entry.path ?? item.path) === item.path;
  const reviewed = list.reviewed ?? [];
  for (const entry of reviewed) {
    if (!(entry.reason?.length > 20))
      problems.push(`${entry.rule}: ${entry.text}: give the reason`);
    if (!found.candidates.some((item) => same(entry, item)))
      problems.push(
        `Reviewed but no longer there: ${entry.rule}: ${entry.text}`,
      );
  }
  return {
    problems,
    broken,
    surfaces: found.surfaces.map((name) => ({
      name,
      class: listed.get(name)?.class ?? null,
      capability: listed.get(name)?.capability ?? null,
    })),
    unlisted: found.surfaces.filter((name) => !listed.has(name)),
    candidates: found.candidates.filter(
      (item) => !reviewed.some((entry) => same(entry, item)),
    ),
    reviewed: reviewed.length,
    // What only the owner can settle, or what is known to be missing.
    decisions: list.groups
      .filter((group) => CLASSES.slice(3, 6).includes(group.class))
      .map(({ class: kind, reason, surfaces }) => ({ kind, reason, surfaces })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--root");
  const root = at > 0 ? process.argv[at + 1] : ".";
  const list = JSON.parse(readFileSync(join(root, LIST), "utf8"));
  const inventory = join(root, "docs/PRODUCT_CAPABILITIES.json");
  const capabilities = existsSync(inventory)
    ? JSON.parse(readFileSync(inventory, "utf8"))
    : [];
  const result = compare(
    await discover(root, list.read, capabilities),
    list,
    capabilities.map((c) => c.id),
  );
  writeFileSync(
    join(root, "functional-surfaces.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  const { surfaces, broken, unlisted, candidates, problems } = result;
  console.log(
    `${surfaces.length} surfaces, ${unlisted.length} not listed, ${broken.length} broken, ${candidates.length} to review`,
  );
  for (const item of broken)
    console.log(
      `broken: ${item.problem}: ${item.name} ${item.path ?? ""}:${item.line ?? ""}`,
    );
  for (const name of unlisted) console.log(`not listed: ${name}`);
  for (const item of candidates)
    console.log(
      `review: ${item.rule}: ${item.path ?? ""}:${item.line ?? ""} ${item.text}`,
    );
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  }
}
