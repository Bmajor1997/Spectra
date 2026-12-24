import { useEffect, useRef, useState } from "react";
import { useSpectra } from "../state/store";
import {
  DEBUGGER_NAME,
  GO_SOURCE,
  JS_SOURCE,
  NATIVE_SOURCE,
  useDebug,
  type DebugKind,
  type Variable,
} from "./debugClient";

/** The last program and debugger chosen per repository and family, for this run of Spectra. */
const lastChoice = new Map<string, { program: string; kind: DebugKind }>();

/** Debuggers that run a program chosen from the repository rather than the open file. */
const FAMILIES = {
  native: {
    kinds: ["gdb", "lldb"] as DebugKind[],
    missing: "Debug: no GDB or LLDB",
    missingTitle:
      "Neither GDB 14+ nor lldb-dap was found. Spectra does not install debuggers.",
    title:
      "Run a program built from this repository under GDB or LLDB, stopping at the breakpoints set in its sources",
    none: "No built program found (looked in the repository root, target/debug, build, out, bin and similar folders). Build it with debug information first.",
    label: "Program",
  },
  go: {
    kinds: ["delve"] as DebugKind[],
    missing: "Debug: no Delve",
    missingTitle:
      "Delve (dlv) was not found on PATH or in ~/go/bin. Spectra does not install debuggers.",
    title:
      "Build a Go main package of this repository and run it under Delve, stopping at the breakpoints set in its sources",
    none: "No Go main package found (a folder with a .go file declaring package main, four levels deep at most).",
    label: "Package",
  },
};

/**
 * Start a debugger on a program of the repository, from one of its source
 * files: a built executable under GDB or LLDB (C, C++, Rust…), or a Go main
 * package under Delve. The breakpoints are set in the sources.
 */
function ProgramDebug({
  repoId,
  busy,
  family,
}: {
  repoId: string;
  busy: boolean;
  family: keyof typeof FAMILIES;
}) {
  const gdb = useDebug((s) => s.gdb);
  const lldb = useDebug((s) => s.lldb);
  const delve = useDebug((s) => s.delve);
  const found: Record<string, string | null> = { gdb, lldb, delve };
  const f = FAMILIES[family];
  const [open, set_open] = useState(false);
  const [programs, set_programs] = useState<string[] | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const kinds = f.kinds.filter((k) => found[k as "gdb" | "lldb" | "delve"]);
  const last = lastChoice.get(`${repoId}\n${family}`);
  const [program, set_program] = useState(last?.program ?? "");
  const [kind, set_kind] = useState<DebugKind>(
    last?.kind ?? kinds[0] ?? f.kinds[0],
  );
  if (!kinds.length)
    return (
      <span className="muted source__lsp" title={f.missingTitle}>
        {f.missing}
      </span>
    );
  const show = () => {
    set_open(!open);
    if (open) return;
    set_error(null);
    void (async () => {
      const core = await import("@tauri-apps/api/core");
      const list = await core.invoke<string[]>("debug_programs", {
        repoId,
        kind: kinds[0],
      });
      set_programs(list);
      if (!list.includes(program)) set_program(list[0] ?? "");
    })().catch((e: unknown) => set_error(String(e)));
  };
  return (
    <span className="debug-native">
      <button
        className="btn btn--ghost source__lsp"
        disabled={busy}
        aria-expanded={open}
        onClick={show}
        title={f.title}
      >
        Debug…
      </button>
      {open && (
        <span
          className="debug-native__pop"
          role="group"
          aria-label="Debug a built program"
        >
          {error && <span className="console__error">{error}</span>}
          {programs?.length === 0 && <span className="muted">{f.none}</span>}
          {programs && programs.length > 0 && (
            <>
              <label>
                {f.label}{" "}
                <select
                  className="mono"
                  value={program}
                  onChange={(e) => set_program(e.target.value)}
                >
                  {programs.map((p) => (
                    <option key={p} value={p}>
                      {p === "." ? ". (repository root)" : p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Debugger{" "}
                <select
                  value={kind}
                  onChange={(e) => set_kind(e.target.value as DebugKind)}
                >
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {DEBUGGER_NAME[k]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn btn--primary"
                disabled={!program || busy}
                title="Guardian asks first unless you approved this program for the session; the program runs with your account's privileges."
                onClick={() => {
                  lastChoice.set(`${repoId}\n${family}`, { program, kind });
                  set_open(false);
                  void useDebug.getState().start(repoId, program, kind);
                }}
              >
                Start
              </button>
            </>
          )}
        </span>
      )}
    </span>
  );
}

/**
 * Start the debugger (desktop app only; asks Guardian first): a Python or
 * JavaScript file directly, a built program from a native source file, or a
 * Go main package from a Go file.
 */
export function DebugButton({
  repoId,
  path,
  disabled,
}: {
  repoId: string;
  path: string;
  disabled?: boolean;
}) {
  const python = useDebug((s) => s.python);
  const node = useDebug((s) => s.node);
  const load = useDebug((s) => s.load);
  const session = useDebug((s) => s.session);
  useEffect(() => void load(), [load]);
  if (python === undefined) return null;
  const busy =
    !!session &&
    ["authorizing", "starting", "running", "paused"].includes(session.status);
  if (NATIVE_SOURCE.test(path) || GO_SOURCE.test(path))
    return (
      <ProgramDebug
        repoId={repoId}
        busy={busy || !!disabled}
        family={GO_SOURCE.test(path) ? "go" : "native"}
      />
    );
  const kind: DebugKind = JS_SOURCE.test(path) ? "node" : "python";
  const runner = kind === "node" ? node : python;
  if (runner === null)
    return (
      <span
        className="muted source__lsp"
        title={
          kind === "node"
            ? "js-debug was not found (dapDebugServer.js from its js-debug-dap release, unpacked into your local data folder as js-debug), or Node.js is not on PATH. Spectra does not install debuggers."
            : "Python was not found on PATH. Spectra does not install Python or debugpy."
        }
      >
        {kind === "node" ? "Debug: no js-debug" : "Debug: no Python"}
      </span>
    );
  return (
    <button
      className="btn btn--ghost source__lsp"
      disabled={busy || disabled}
      title={
        busy
          ? `Debugging ${session!.program}. Stop it to debug another file.`
          : disabled
            ? "Save your changes first: the debugger runs the file on disk"
            : `Run ${path} under ${DEBUGGER_NAME[kind]} (${runner}) with your breakpoints. Guardian asks first unless you approved this program for the session; the program runs with your account's privileges.`
      }
      onClick={() => void useDebug.getState().start(repoId, path, kind)}
    >
      Debug
    </button>
  );
}

function VariableRow({ v, depth }: { v: Variable; depth: number }) {
  const [open, set_open] = useState(false);
  const children = useDebug((s) =>
    v.ref ? s.variables.get(v.ref) : undefined,
  );
  const expand = useDebug((s) => s.expand);
  return (
    <>
      <div className="debug__var" style={{ paddingLeft: 8 + depth * 14 }}>
        {v.ref ? (
          <button
            className="debug__twisty"
            aria-expanded={open}
            aria-label={`${open ? "Collapse" : "Expand"} ${v.name}`}
            onClick={() => {
              if (!open) expand(v.ref);
              set_open(!open);
            }}
          >
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="debug__twisty" />
        )}
        <span className="debug__name">{v.name}</span>
        <span
          className="debug__value"
          title={v.type ? `${v.type}: ${v.value}` : v.value}
        >
          {v.value}
        </span>
      </div>
      {open &&
        children?.map((c, i) => (
          <VariableRow key={`${c.name}:${i}`} v={c} depth={depth + 1} />
        ))}
      {open && !children && (
        <div
          className="debug__var muted"
          style={{ paddingLeft: 22 + depth * 14 }}
        >
          Loading…
        </div>
      )}
    </>
  );
}

const STATUS: Record<string, string> = {
  authorizing: "Awaiting Guardian approval…",
  denied: "Not started",
  starting: "Starting…",
  running: "Running",
  paused: "Paused",
  ended: "Ended",
  failed: "Could not start",
};

/** Controls, call stack, variables and output of the repository's debug session. */
export default function DebugPanel() {
  const repoId = useSpectra((s) => s.repoId);
  const session = useDebug((s) => s.session);
  const output = useDebug((s) => s.output);
  const variables = useDebug((s) => s.variables);
  const out = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);
  useEffect(() => {
    // Keys like other debuggers, only while a session is live.
    const on_key = (e: KeyboardEvent) => {
      const d = useDebug.getState();
      const s = d.session;
      if (!s || !["running", "paused"].includes(s.status)) return;
      if (e.key === "F5" && e.shiftKey) {
        e.preventDefault();
        void d.stop();
        return;
      }
      const map: Record<string, Parameters<typeof d.control>[0]> = {
        F5: s.status === "paused" ? "continue" : "pause",
        F10: "next",
        F11: e.shiftKey ? "stepOut" : "stepIn",
      };
      const c = map[e.key];
      if (!c) return;
      e.preventDefault();
      d.control(c);
    };
    window.addEventListener("keydown", on_key);
    return () => window.removeEventListener("keydown", on_key);
  }, []);
  if (!session || session.repoId !== repoId) return null;
  const d = useDebug.getState();
  const paused = session.status === "paused";
  const live = ["starting", "running", "paused"].includes(session.status);
  const authorizing = session.status === "authorizing";
  return (
    <section className="debug" aria-label="Debugger">
      <header className="debug__head">
        <span className={`debug__status debug__status--${session.status}`}>
          {STATUS[session.status]}
        </span>
        <span className="mono debug__program" title={session.program}>
          {session.program}
        </span>
        <span className="muted">{DEBUGGER_NAME[session.kind]}</span>
        {paused && session.reason && (
          <span className="muted">on {session.reason}</span>
        )}
        {session.status === "ended" &&
          session.exitCode !== undefined &&
          !Number.isNaN(session.exitCode) && (
            <span className="muted">exit code {session.exitCode}</span>
          )}
        {session.error && (
          <span
            className={session.status === "denied" ? "muted" : "debug__error"}
          >
            {session.error}
          </span>
        )}
        <span className="debug__spacer" />
        {authorizing ? null : live ? (
          <>
            {paused ? (
              <button
                className="btn btn--ghost"
                onClick={() => d.control("continue")}
                title="Continue (F5)"
              >
                Continue
              </button>
            ) : (
              <button
                className="btn btn--ghost"
                disabled={session.status !== "running"}
                onClick={() => d.control("pause")}
                title="Pause (F5)"
              >
                Pause
              </button>
            )}
            <button
              className="btn btn--ghost"
              disabled={!paused}
              onClick={() => d.control("next")}
              title="Step over (F10)"
            >
              Step over
            </button>
            <button
              className="btn btn--ghost"
              disabled={!paused}
              onClick={() => d.control("stepIn")}
              title="Step into (F11)"
            >
              Step into
            </button>
            <button
              className="btn btn--ghost"
              disabled={!paused}
              onClick={() => d.control("stepOut")}
              title="Step out (Shift+F11)"
            >
              Step out
            </button>
            <button
              className="btn btn--ghost"
              onClick={() => void d.stop()}
              title="Stop the program and the debugger (Shift+F5)"
            >
              Stop
            </button>
          </>
        ) : (
          <button
            className="icon-btn"
            aria-label="Close debugger"
            onClick={d.dismiss}
          >
            ×
          </button>
        )}
      </header>
      <div className="debug__body">
        <div className="debug__col" aria-label="Call stack">
          <div className="debug__title">Call stack</div>
          {session.frames.length === 0 && (
            <div className="muted debug__empty">
              {paused ? "Loading…" : "Shown when paused"}
            </div>
          )}
          {session.frames.map((f) => (
            <button
              key={f.id}
              className={`debug__frame${f.id === session.frame ? " is-active" : ""}${f.path ? "" : " is-outside"}`}
              onClick={() => d.select_frame(f.id)}
              title={
                f.path
                  ? `${f.path}:${f.line}`
                  : `${f.source}:${f.line} (outside this repository)`
              }
            >
              <span>{f.name}</span>
              <span className="muted mono">
                {f.path ?? f.source}:{f.line}
              </span>
            </button>
          ))}
        </div>
        <div className="debug__col" aria-label="Variables">
          <div className="debug__title">Variables</div>
          {session.scopes.length === 0 && (
            <div className="muted debug__empty">
              {paused ? "Loading…" : "Shown when paused"}
            </div>
          )}
          {session.scopes.map((sc, i) => (
            <ScopeRow
              key={sc.ref}
              name={sc.name}
              refId={sc.ref}
              vars={variables.get(sc.ref)}
              initiallyOpen={i === 0 && !sc.expensive}
            />
          ))}
        </div>
        <pre
          className="debug__output mono"
          ref={out}
          aria-label="Program output"
        >
          {output.map((o, i) => (
            <span
              key={i}
              className={o.category === "stderr" ? "debug__stderr" : undefined}
            >
              {o.text}
            </span>
          ))}
        </pre>
      </div>
    </section>
  );
}

function ScopeRow({
  name,
  refId,
  vars,
  initiallyOpen,
}: {
  name: string;
  refId: number;
  vars?: Variable[];
  initiallyOpen: boolean;
}) {
  const [open, set_open] = useState(initiallyOpen);
  const expand = useDebug((s) => s.expand);
  return (
    <>
      <button
        className="debug__scope"
        aria-expanded={open}
        onClick={() => {
          if (!open) expand(refId);
          set_open(!open);
        }}
      >
        {open ? "▾" : "▸"} {name}
      </button>
      {open &&
        vars?.map((v, i) => (
          <VariableRow key={`${v.name}:${i}`} v={v} depth={1} />
        ))}
      {open && !vars && (
        <div className="debug__var muted" style={{ paddingLeft: 22 }}>
          Loading…
        </div>
      )}
      {open && vars?.length === 0 && (
        <div className="debug__var muted" style={{ paddingLeft: 22 }}>
          None
        </div>
      )}
    </>
  );
}
