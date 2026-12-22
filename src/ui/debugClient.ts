/**
 * Debugging a repository's Python file with debugpy, over the Debug Adapter
 * Protocol. Nothing is installed: the user needs Python on PATH with debugpy
 * importable, and starting needs Guardian's native approval for the program.
 * The native side (src-tauri/src/dap.rs) builds the launch configuration,
 * relays only stepping and inspection requests (no expression evaluation) and
 * keeps source paths repository-relative.
 */
import { create } from "zustand";
import { bridge } from "../bridge";
import { useDiagnostics } from "../state/diagnostics";

interface Frame {
  id: number;
  name: string;
  line: number;
  column: number;
  /** Repository-relative; null for frames outside the repository. */
  path: string | null;
  source: string;
}
export interface Variable {
  name: string;
  value: string;
  type?: string;
  /** Non-zero when it has children. */
  ref: number;
}
interface Scope {
  name: string;
  ref: number;
  expensive: boolean;
}

/** `authorizing`: waiting for Guardian's decision; nothing runs yet. `denied`: not approved. */
type Status =
  | "authorizing"
  | "starting"
  | "running"
  | "paused"
  | "ended"
  | "failed"
  | "denied";
/** Which adapter runs a session (dap::Kind). */
export type DebugKind = "python" | "gdb" | "lldb" | "delve" | "node";
export const DEBUGGER_NAME: Record<DebugKind, string> = {
  python: "debugpy",
  gdb: "GDB",
  lldb: "LLDB",
  delve: "Delve",
  node: "js-debug",
};
/** Source files whose breakpoints a native debugger (GDB, LLDB) can hit. */
export const NATIVE_SOURCE =
  /\.(c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx|m|mm|rs|zig|swift|f90|f|d|nim|odin)$/i;
/** Go sources: Delve builds and runs a main package of the repository. */
export const GO_SOURCE = /\.go$/i;
/** JavaScript run directly by Node.js under js-debug. */
export const JS_SOURCE = /\.(js|mjs|cjs)$/i;

export interface DebugSession {
  id: number;
  repoId: string;
  program: string;
  kind: DebugKind;
  status: Status;
  error?: string;
  exitCode?: number;
  threadId?: number;
  reason?: string;
  frames: Frame[];
  frame?: number;
  scopes: Scope[];
}

interface DebugState {
  /** The Python interpreter found on PATH, if any; undefined until loaded. */
  python: string | null | undefined;
  /** GDB and lldb-dap found, if any (null until loaded or when absent). */
  gdb: string | null;
  lldb: string | null;
  /** Delve and js-debug found, if any. */
  delve: string | null;
  node: string | null;
  /** Breakpoint lines by `${repoId}/${path}`. */
  breakpoints: Map<string, number[]>;
  session: DebugSession | null;
  /** Loaded children by variables reference. */
  variables: Map<number, Variable[]>;
  output: { category: string; text: string }[];
  load(): Promise<void>;
  toggle(repoId: string, path: string, line: number): void;
  start(repoId: string, program: string, kind?: DebugKind): Promise<void>;
  control(command: "continue" | "next" | "stepIn" | "stepOut" | "pause"): void;
  stop(): Promise<void>;
  dismiss(): void;
  selectFrame(id: number): void;
  expand(ref: number): void;
}

const REQUEST_MS = 15_000;
const MAX_OUTPUT = 2000;
export const bpKey = (repoId: string, path: string) => `${repoId}/${path}`;

async function invoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const core = await import("@tauri-apps/api/core");
  return core.invoke<T>(cmd, args);
}

let seq = 0;
const pending = new Map<
  string,
  { resolve(v: unknown): void; reject(e: Error): void }
>();
let initialized: (() => void) | null = null;

function request<T>(
  session: number,
  command: string,
  args: unknown = {},
  ms = REQUEST_MS,
): Promise<T> {
  const id = ++seq;
  const slot = `${session}:${id}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(slot);
      reject(Error(`${command} timed out`));
    }, ms);
    pending.set(slot, {
      resolve: (v) => (window.clearTimeout(timer), resolve(v as T)),
      reject: (e) => (window.clearTimeout(timer), reject(e)),
    });
    invoke("debug_send", {
      session,
      message: { seq: id, type: "request", command, arguments: args },
    }).catch((e) => {
      pending.delete(slot);
      window.clearTimeout(timer);
      reject(e instanceof Error ? e : Error(String(e)));
    });
  });
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useDebug = create<DebugState>((set, get) => {
  const patch = (s: Partial<DebugSession>) => {
    const cur = get().session;
    if (cur) set({ session: { ...cur, ...s } });
  };
  const live = () => {
    const s = get().session;
    return s &&
      ["authorizing", "starting", "running", "paused"].includes(s.status)
      ? s
      : null;
  };
  const sendBreakpoints = (s: DebugSession, path: string) =>
    request(s.id, "setBreakpoints", {
      source: { path },
      breakpoints: (get().breakpoints.get(bpKey(s.repoId, path)) ?? []).map(
        (line) => ({ line }),
      ),
    }).catch(() => {});
  return {
    python: undefined,
    gdb: null,
    lldb: null,
    delve: null,
    node: null,
    breakpoints: new Map(),
    session: null,
    variables: new Map(),
    output: [],
    async load() {
      if (bridge.kind !== "tauri" || get().python !== undefined) return;
      type Found = {
        python: string | null;
        gdb?: string | null;
        lldb?: string | null;
        delve?: string | null;
        node?: string | null;
      };
      const info = await invoke<Found>("debug_available").catch(
        (): Found => ({ python: null }),
      );
      set({
        python: info.python,
        gdb: info.gdb ?? null,
        lldb: info.lldb ?? null,
        delve: info.delve ?? null,
        node: info.node ?? null,
      });
    },
    toggle(repoId, path, line) {
      const k = bpKey(repoId, path);
      const lines = new Set(get().breakpoints.get(k) ?? []);
      if (!lines.delete(line)) lines.add(line);
      const breakpoints = new Map(get().breakpoints);
      if (lines.size)
        breakpoints.set(
          k,
          [...lines].sort((a, b) => a - b),
        );
      else breakpoints.delete(k);
      set({ breakpoints });
      const s = live();
      if (s && s.repoId === repoId && s.status !== "starting")
        void sendBreakpoints(s, path);
    },
    async start(repoId, program, kind = "python") {
      if (live()) return;
      await listen();
      set({
        session: {
          id: 0,
          repoId,
          program,
          kind,
          status: "authorizing",
          frames: [],
          scopes: [],
        },
        variables: new Map(),
        output: [],
      });
      let id = 0;
      try {
        try {
          id = await invoke<number>("debug_start", { repoId, program, kind });
        } catch (e) {
          const m = message(e);
          // Guardian's decision, not a failure of the debugger.
          if (m === "Cancelled" || m === "Authorization expired") {
            patch({
              status: "denied",
              error:
                m === "Cancelled"
                  ? "Not approved in Guardian"
                  : "Guardian authorization expired",
            });
            return;
          }
          throw e;
        }
        patch({ id, status: "starting" });
        const ready = new Promise<void>((resolve) => (initialized = resolve));
        await request(id, "initialize", {
          clientName: "Spectra",
          linesStartAt1: true,
          columnsStartAt1: true,
          supportsVariableType: true,
        });
        const breakpoints = async () => {
          const s = get().session!;
          for (const [k] of get().breakpoints) {
            if (k.startsWith(`${repoId}/`))
              await sendBreakpoints(s, k.slice(repoId.length + 1));
          }
        };
        let launched: Promise<unknown>;
        if (kind === "gdb") {
          // GDB 15 starts the program inside launch and ignores configurationDone, so
          // breakpoints must be set first. It sends "initialized" right after initialize.
          await Promise.race([
            ready,
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("GDB did not get ready")),
                30_000,
              ),
            ),
          ]);
          await breakpoints();
          launched = request(id, "launch", {}, 60_000);
          launched.catch(() => {});
        } else {
          // debugpy answers launch only after configurationDone; the others send
          // "initialized" after launch.
          launched = request(id, "launch", {}, 60_000);
          launched.catch(() => {});
          await Promise.race([ready, launched.then(() => {})]);
          await breakpoints();
        }
        // GDB 15 answers these two with "notStopped" while the program it has
        // already started runs; that is not a failure of the session.
        const running = (e: unknown) => {
          if (kind === "gdb" && message(e) === "notStopped") return;
          throw e;
        };
        await request(id, "setExceptionBreakpoints", {
          filters: kind === "python" || kind === "node" ? ["uncaught"] : [],
        }).catch(running);
        await request(id, "configurationDone").catch(running);
        await launched;
        if (get().session?.status === "starting") patch({ status: "running" });
      } catch (e) {
        if (id)
          await invoke("debug_stop", { repoId, session: id }).catch(() => {});
        patch({ status: "failed", error: message(e) });
      } finally {
        initialized = null;
      }
    },
    control(command) {
      const s = live();
      if (!s?.id || s.status === "starting" || s.status === "authorizing")
        return;
      if (command !== "pause" && s.status !== "paused") return;
      if (command === "pause" && s.status !== "running") return;
      // DAP: continue and the steps take the thread; pause takes any thread (0 is not one).
      void request(s.id, command, { threadId: s.threadId ?? 1 }).catch((e) =>
        patch({ error: message(e) }),
      );
    },
    async stop() {
      const s = live();
      if (!s) return;
      if (s.id) {
        await request(
          s.id,
          "disconnect",
          { terminateDebuggee: true },
          3000,
        ).catch(() => {});
        await invoke("debug_stop", { repoId: s.repoId, session: s.id }).catch(
          () => {},
        );
      }
      patch({ status: "ended", frames: [], scopes: [], frame: undefined });
    },
    dismiss() {
      if (!live()) set({ session: null, variables: new Map(), output: [] });
    },
    selectFrame(frameId) {
      const s = get().session;
      const f = s?.frames.find((x) => x.id === frameId);
      if (!s || !f) return;
      patch({ frame: frameId, scopes: [] });
      set({ variables: new Map() });
      if (f.path)
        useDiagnostics.getState().showAt(f.path, f.line, f.column, false);
      void request<{
        scopes: {
          name: string;
          variablesReference: number;
          expensive?: boolean;
        }[];
      }>(s.id, "scopes", {
        frameId,
      })
        .then((r) => {
          if (get().session?.frame !== frameId) return;
          const scopes = r.scopes.map((x) => ({
            name: x.name,
            ref: x.variablesReference,
            expensive: !!x.expensive,
          }));
          patch({ scopes });
          // The first scope (locals) opens by default.
          if (scopes[0] && !scopes[0].expensive) get().expand(scopes[0].ref);
        })
        .catch(() => {});
    },
    expand(ref) {
      const s = get().session;
      if (!s?.id || !ref || get().variables.has(ref)) return;
      void request<{
        variables: {
          name: string;
          value: string;
          type?: string;
          variablesReference: number;
        }[];
      }>(s.id, "variables", { variablesReference: ref })
        .then((r) => {
          if (get().session !== s && get().session?.id !== s.id) return;
          const variables = new Map(get().variables);
          variables.set(
            ref,
            r.variables.slice(0, 500).map((v) => ({
              name: v.name,
              value: v.value,
              type: v.type,
              ref: v.variablesReference,
            })),
          );
          set({ variables });
        })
        .catch(() => {});
    },
  };
});

/** The selected frame's location inside the repository, for the editor's current-line marker. */
export function currentLine(
  s: DebugSession | null,
): { repoId: string; path: string; line: number } | null {
  if (!s || s.status !== "paused") return null;
  const f = s.frames.find((x) => x.id === s.frame);
  return f?.path ? { repoId: s.repoId, path: f.path, line: f.line } : null;
}

interface Message {
  type: "response" | "event";
  request_seq?: number;
  success?: boolean;
  message?: string;
  body?: Record<string, unknown>;
  event?: string;
}

function onMessage(session: number, m: Message) {
  const state = useDebug.getState();
  if (m.type === "response") {
    const slot = `${session}:${m.request_seq}`;
    const p = pending.get(slot);
    pending.delete(slot);
    if (m.success === false) p?.reject(Error(m.message || "Request failed"));
    else p?.resolve(m.body ?? null);
    return;
  }
  const s = state.session;
  if (!s || s.id !== session) return;
  const set = (x: Partial<DebugSession>) =>
    useDebug.setState({ session: { ...useDebug.getState().session!, ...x } });
  const body = m.body ?? {};
  switch (m.event) {
    case "initialized":
      initialized?.();
      break;
    case "output": {
      const category = String(body.category ?? "console");
      const text = String(body.output ?? "");
      const output = [...state.output, { category, text }];
      useDebug.setState({
        output: output.length > MAX_OUTPUT ? output.slice(-MAX_OUTPUT) : output,
      });
      break;
    }
    case "stopped": {
      const threadId = Number(body.threadId ?? s.threadId ?? 1);
      set({
        status: "paused",
        threadId,
        reason: String(body.reason ?? ""),
        frames: [],
        scopes: [],
        frame: undefined,
      });
      useDebug.setState({ variables: new Map() });
      void request<{
        stackFrames: {
          id: number;
          name: string;
          line: number;
          column: number;
          source?: { name?: string; path?: string | null };
        }[];
      }>(session, "stackTrace", { threadId, startFrame: 0, levels: 64 })
        .then((r) => {
          const frames: Frame[] = r.stackFrames.map((f) => ({
            id: f.id,
            name: f.name,
            line: f.line,
            column: f.column || 1,
            path: f.source?.path ?? null,
            source: f.source?.name ?? "",
          }));
          set({ frames });
          const top = frames.find((f) => f.path) ?? frames[0];
          if (top) useDebug.getState().selectFrame(top.id);
        })
        .catch(() => {});
      break;
    }
    case "continued":
      set({ status: "running", frames: [], scopes: [], frame: undefined });
      useDebug.setState({ variables: new Map() });
      break;
    case "exited":
      set({ exitCode: Number(body.exitCode) });
      break;
    case "terminated":
      set({ status: "ended", frames: [], scopes: [], frame: undefined });
      // debugpy's adapter waits for the client to disconnect: end the session so
      // the repository can be debugged again.
      void request(session, "disconnect", {}, 3000)
        .catch(() => {})
        .then(() =>
          invoke("debug_stop", { repoId: s.repoId, session }).catch(() => {}),
        );
      break;
  }
}

let listening: Promise<void> | null = null;
function listen(): Promise<void> {
  listening ??= (async () => {
    const { listen: on } = await import("@tauri-apps/api/event");
    await on<{ session: number; message: Message }>("dap-message", (e) =>
      onMessage(e.payload.session, e.payload.message),
    );
    await on<{ session: number; detail: string | null }>("dap-exit", (e) => {
      const { session: id, detail } = e.payload;
      for (const [slot, p] of pending)
        if (slot.startsWith(`${id}:`)) {
          pending.delete(slot);
          p.reject(Error(detail ?? "Debug session stopped"));
        }
      const s = useDebug.getState().session;
      if (s?.id !== id) return;
      // The adapter stopped before it answered: it never started, and its reason is shown.
      if (detail)
        useDebug.setState({
          session: {
            ...s,
            status: "failed",
            error: detail,
            frames: [],
            scopes: [],
          },
        });
      else if (s.status !== "failed")
        useDebug.setState({
          session: {
            ...s,
            status: "ended",
            frames: [],
            scopes: [],
            frame: undefined,
          },
        });
    });
  })();
  return listening;
}
