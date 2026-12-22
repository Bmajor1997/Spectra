import { useEffect, useRef, useState } from 'react';
import { useSpectra } from '../state/store';
import { DEBUGGER_NAME, NATIVE_SOURCE, useDebug, type DebugKind, type Variable } from './debugClient';

/** The last program and debugger chosen per repository, for this run of Spectra. */
const lastNative = new Map<string, { program: string; kind: DebugKind }>();

/**
 * Start GDB or LLDB on a program built in the repository, from one of its
 * source files (C, C++, Rust…). The breakpoints are set in the source; the
 * program is chosen from the executables Spectra finds in build folders.
 */
function NativeDebug({ repoId, busy }: { repoId: string; busy: boolean }) {
  const gdb = useDebug((s) => s.gdb);
  const lldb = useDebug((s) => s.lldb);
  const [open, setOpen] = useState(false);
  const [programs, setPrograms] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const kinds = (['gdb', 'lldb'] as const).filter((k) => (k === 'gdb' ? gdb : lldb));
  const last = lastNative.get(repoId);
  const [program, setProgram] = useState(last?.program ?? '');
  const [kind, setKind] = useState<DebugKind>(last?.kind ?? kinds[0] ?? 'gdb');
  if (!kinds.length)
    return (
      <span className="muted source__lsp" title="Neither GDB 14+ nor lldb-dap was found. Spectra does not install debuggers.">
        Debug: no GDB or LLDB
      </span>
    );
  const show = () => {
    setOpen(!open);
    if (open) return;
    setError(null);
    void (async () => {
      const core = await import('@tauri-apps/api/core');
      const list = await core.invoke<string[]>('debug_programs', { repoId });
      setPrograms(list);
      if (!list.includes(program)) setProgram(list[0] ?? '');
    })().catch((e: unknown) => setError(String(e)));
  };
  return (
    <span className="debug-native">
      <button
        className="btn btn--ghost source__lsp"
        disabled={busy}
        aria-expanded={open}
        onClick={show}
        title="Run a program built from this repository under GDB or LLDB, stopping at the breakpoints set in its sources"
      >
        Debug…
      </button>
      {open && (
        <span className="debug-native__pop" role="group" aria-label="Debug a built program">
          {error && <span className="console__error">{error}</span>}
          {programs?.length === 0 && (
            <span className="muted">
              No built program found (looked in the repository root, target/debug, build, out, bin and similar folders).
              Build it with debug information first.
            </span>
          )}
          {programs && programs.length > 0 && (
            <>
              <label>
                Program{' '}
                <select className="mono" value={program} onChange={(e) => setProgram(e.target.value)}>
                  {programs.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Debugger{' '}
                <select value={kind} onChange={(e) => setKind(e.target.value as DebugKind)}>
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
                  lastNative.set(repoId, { program, kind });
                  setOpen(false);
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

/** Start the debugger: a Python file directly, or a built program from a native source file (desktop app only; asks Guardian first). */
export function DebugButton({ repoId, path, disabled }: { repoId: string; path: string; disabled?: boolean }) {
  const python = useDebug((s) => s.python);
  const load = useDebug((s) => s.load);
  const session = useDebug((s) => s.session);
  useEffect(() => void load(), [load]);
  if (python === undefined) return null;
  if (NATIVE_SOURCE.test(path)) {
    const busy = !!session && ['authorizing', 'starting', 'running', 'paused'].includes(session.status);
    return <NativeDebug repoId={repoId} busy={busy || !!disabled} />;
  }
  if (python === null)
    return (
      <span
        className="muted source__lsp"
        title="Python was not found on PATH. Spectra does not install Python or debugpy."
      >
        Debug: no Python
      </span>
    );
  const busy = !!session && ['authorizing', 'starting', 'running', 'paused'].includes(session.status);
  return (
    <button
      className="btn btn--ghost source__lsp"
      disabled={busy || disabled}
      title={
        busy
          ? `Debugging ${session!.program}. Stop it to debug another file.`
          : disabled
            ? 'Save your changes first: the debugger runs the file on disk'
            : `Run ${path} under debugpy (${python}) with your breakpoints. Guardian asks first unless you approved this program for the session; the program runs with your account's privileges.`
      }
      onClick={() => void useDebug.getState().start(repoId, path)}
    >
      Debug
    </button>
  );
}

function VariableRow({ v, depth }: { v: Variable; depth: number }) {
  const [open, setOpen] = useState(false);
  const children = useDebug((s) => (v.ref ? s.variables.get(v.ref) : undefined));
  const expand = useDebug((s) => s.expand);
  return (
    <>
      <div className="debug__var" style={{ paddingLeft: 8 + depth * 14 }}>
        {v.ref ? (
          <button
            className="debug__twisty"
            aria-expanded={open}
            aria-label={`${open ? 'Collapse' : 'Expand'} ${v.name}`}
            onClick={() => {
              if (!open) expand(v.ref);
              setOpen(!open);
            }}
          >
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="debug__twisty" />
        )}
        <span className="debug__name">{v.name}</span>
        <span className="debug__value" title={v.type ? `${v.type}: ${v.value}` : v.value}>
          {v.value}
        </span>
      </div>
      {open && children?.map((c, i) => <VariableRow key={`${c.name}:${i}`} v={c} depth={depth + 1} />)}
      {open && !children && (
        <div className="debug__var muted" style={{ paddingLeft: 22 + depth * 14 }}>
          Loading…
        </div>
      )}
    </>
  );
}

const STATUS: Record<string, string> = {
  authorizing: 'Awaiting Guardian approval…',
  denied: 'Not started',
  starting: 'Starting…',
  running: 'Running',
  paused: 'Paused',
  ended: 'Ended',
  failed: 'Could not start',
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
    const onKey = (e: KeyboardEvent) => {
      const d = useDebug.getState();
      const s = d.session;
      if (!s || !['running', 'paused'].includes(s.status)) return;
      if (e.key === 'F5' && e.shiftKey) {
        e.preventDefault();
        void d.stop();
        return;
      }
      const map: Record<string, Parameters<typeof d.control>[0]> = {
        F5: s.status === 'paused' ? 'continue' : 'pause',
        F10: 'next',
        F11: e.shiftKey ? 'stepOut' : 'stepIn',
      };
      const c = map[e.key];
      if (!c) return;
      e.preventDefault();
      d.control(c);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!session || session.repoId !== repoId) return null;
  const d = useDebug.getState();
  const paused = session.status === 'paused';
  const live = ['starting', 'running', 'paused'].includes(session.status);
  const authorizing = session.status === 'authorizing';
  return (
    <section className="debug" aria-label="Debugger">
      <header className="debug__head">
        <span className={`debug__status debug__status--${session.status}`}>{STATUS[session.status]}</span>
        <span className="mono debug__program" title={session.program}>
          {session.program}
        </span>
        <span className="muted">{DEBUGGER_NAME[session.kind]}</span>
        {paused && session.reason && <span className="muted">on {session.reason}</span>}
        {session.status === 'ended' && session.exitCode !== undefined && !Number.isNaN(session.exitCode) && (
          <span className="muted">exit code {session.exitCode}</span>
        )}
        {session.error && (
          <span className={session.status === 'denied' ? 'muted' : 'debug__error'}>{session.error}</span>
        )}
        <span className="debug__spacer" />
        {authorizing ? null : live ? (
          <>
            {paused ? (
              <button className="btn btn--ghost" onClick={() => d.control('continue')} title="Continue (F5)">
                Continue
              </button>
            ) : (
              <button
                className="btn btn--ghost"
                disabled={session.status !== 'running'}
                onClick={() => d.control('pause')}
                title="Pause (F5)"
              >
                Pause
              </button>
            )}
            <button
              className="btn btn--ghost"
              disabled={!paused}
              onClick={() => d.control('next')}
              title="Step over (F10)"
            >
              Step over
            </button>
            <button
              className="btn btn--ghost"
              disabled={!paused}
              onClick={() => d.control('stepIn')}
              title="Step into (F11)"
            >
              Step into
            </button>
            <button
              className="btn btn--ghost"
              disabled={!paused}
              onClick={() => d.control('stepOut')}
              title="Step out (Shift+F11)"
            >
              Step out
            </button>
            <button className="btn btn--ghost" onClick={() => void d.stop()} title="Stop the program and the debugger (Shift+F5)">
              Stop
            </button>
          </>
        ) : (
          <button className="icon-btn" aria-label="Close debugger" onClick={d.dismiss}>
            ×
          </button>
        )}
      </header>
      <div className="debug__body">
        <div className="debug__col" aria-label="Call stack">
          <div className="debug__title">Call stack</div>
          {session.frames.length === 0 && (
            <div className="muted debug__empty">{paused ? 'Loading…' : 'Shown when paused'}</div>
          )}
          {session.frames.map((f) => (
            <button
              key={f.id}
              className={`debug__frame${f.id === session.frame ? ' is-active' : ''}${f.path ? '' : ' is-outside'}`}
              onClick={() => d.selectFrame(f.id)}
              title={f.path ? `${f.path}:${f.line}` : `${f.source}:${f.line} (outside this repository)`}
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
            <div className="muted debug__empty">{paused ? 'Loading…' : 'Shown when paused'}</div>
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
        <pre className="debug__output mono" ref={out} aria-label="Program output">
          {output.map((o, i) => (
            <span key={i} className={o.category === 'stderr' ? 'debug__stderr' : undefined}>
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
  const [open, setOpen] = useState(initiallyOpen);
  const expand = useDebug((s) => s.expand);
  return (
    <>
      <button
        className="debug__scope"
        aria-expanded={open}
        onClick={() => {
          if (!open) expand(refId);
          setOpen(!open);
        }}
      >
        {open ? '▾' : '▸'} {name}
      </button>
      {open && vars?.map((v, i) => <VariableRow key={`${v.name}:${i}`} v={v} depth={1} />)}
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
