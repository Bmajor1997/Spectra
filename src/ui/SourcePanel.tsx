import { source_columns } from "./layout";
import Editor, { DiffEditor, loader, type OnMount } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { bridge, type SourceFile } from "../bridge";
import { useAgents } from "../state/agents";
import { useAsks } from "../state/asks";
import { useDiagnostics } from "../state/diagnostics";
import {
  clear_draft,
  draft_key,
  get_draft,
  keep_draft,
  useDraftsVersion,
} from "../state/drafts";
import { useSpectra } from "../state/store";
import { palette } from "../theme";
import {
  load_context,
  model_path,
  release_for_editor,
  retain_after_editor,
  setup_languages,
} from "./languageService";
import DebugPanel, { DebugButton } from "./DebugPanel";
import {
  bp_key,
  current_line,
  GO_SOURCE,
  JS_SOURCE,
  NATIVE_SOURCE,
  useDebug,
} from "./debugClient";
import { useContextMenu } from "./ContextMenu";
import { code_menu } from "./menus";
import { useLsp } from "./lspClient";

const WhatChanged = lazy(() => import("./WhatChanged"));

// Bundle Monaco locally: no CDN loading (CSP: script-src 'self').
(
  self as unknown as { MonacoEnvironment: monaco.Environment }
).MonacoEnvironment = {
  getWorker: (_id: string, label: string) => {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less")
      return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor")
      return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });
setup_languages();

monaco.editor.defineTheme("spectra-obsidian", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "comment", foreground: "6b7280", fontStyle: "italic" },
    { token: "keyword", foreground: "E4B67C" },
    { token: "string", foreground: "c9b79c" },
    { token: "number", foreground: "FFB54A" },
    { token: "type", foreground: "d6c3a5" },
  ],
  colors: {
    "editor.background": palette.surface,
    "editor.lineHighlightBackground": "#16181d",
    "editorLineNumber.foreground": "#3a3f49",
    "editorLineNumber.activeForeground": "#BA854B",
    "editor.selectionBackground": "#64401E88",
    "editorCursor.foreground": "#E4B67C",
    "scrollbarSlider.background": "#ffffff14",
  },
});

const LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  md: "markdown",
  rs: "rust",
  py: "python",
  go: "go",
  java: "java",
  kt: "kotlin",
  cs: "csharp",
  cpp: "cpp",
  cc: "cpp",
  h: "cpp",
  hpp: "cpp",
  c: "c",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  xml: "xml",
  svg: "xml",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  sh: "shell",
  bash: "shell",
  ps1: "powershell",
  sql: "sql",
  swift: "swift",
  rb: "ruby",
  php: "php",
  dart: "dart",
  lua: "lua",
  r: "r",
  graphql: "graphql",
  dockerfile: "dockerfile",
  vue: "html",
};

/**
 * Start or stop a language server already on PATH for this file's language.
 * Shown only in the desktop app, for languages Spectra knows a server for.
 */
function LanguageServer({
  repoId,
  language,
}: {
  repoId: string;
  language: string;
}) {
  const servers = useLsp((s) => s.servers);
  const load = useLsp((s) => s.load);
  const server = servers?.find((s) => s.languages.includes(language));
  const session = useLsp((s) =>
    server ? s.sessions.get(`${repoId}/${server.id}`) : undefined,
  );
  useEffect(() => void load(), [load]);
  if (!server) return null;
  if (!server.found)
    return (
      <span
        className="muted source__lsp"
        title={`${server.name} was not found on PATH. Spectra does not install language servers.`}
      >
        {server.name}: not found
      </span>
    );
  const running =
    session?.status === "running" || session?.status === "starting";
  return (
    <button
      className={`btn btn--ghost source__lsp${session?.status === "running" ? " is-live" : ""}`}
      disabled={session?.status === "starting"}
      title={
        session?.status === "failed"
          ? `${server.name} could not start: ${session.error}`
          : running
            ? `Stop ${server.name} for this repository`
            : `Start ${server.name} from PATH for hover, definitions, references and its diagnostics (asks for approval). ${server.note}`
      }
      onClick={() =>
        void (running
          ? useLsp.getState().stop(repoId, server.id)
          : useLsp.getState().start(repoId, server.id))
      }
    >
      {session?.status === "starting"
        ? `Starting ${server.name}…`
        : running
          ? `${server.name} on`
          : `Start ${server.name}`}
    </button>
  );
}

export function language_for(path: string): string {
  const base = path.split("/").pop()!.toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  const ext = base.includes(".") ? base.split(".").pop()! : "";
  return LANG[ext] ?? "plaintext";
}

/**
 * Keep the language service's view of a file's imports current: load them at
 * mount, again shortly after edits (new imports) and every 30 s (files changed
 * on disk); when the editor closes, keep its last text for files importing it.
 */
function watch_context(
  editor: monaco.editor.IStandaloneCodeEditor,
  repoId: string,
  path: string,
) {
  let text = editor.getValue();
  let edit = 0;
  const load = () => void load_context(repoId, path, text);
  load();
  const changes = editor.onDidChangeModelContent(() => {
    text = editor.getValue();
    window.clearTimeout(edit);
    edit = window.setTimeout(load, 800);
  });
  const tick = window.setInterval(load, 30_000);
  editor.onDidDispose(() => {
    changes.dispose();
    window.clearTimeout(edit);
    window.clearInterval(tick);
    retain_after_editor(repoId, path, text);
  });
}

export const EDITOR_OPTIONS = {
  minimap: { enabled: false },
  // Show problems in Review mode too (Monaco hides them in read-only editors by default).
  renderValidationDecorations: "on" as const,
  fontSize: 13,
  lineHeight: 20,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  scrollBeyondLastLine: false,
  renderLineHighlight: "line" as const,
  smoothScrolling: true,
  folding: true,
  automaticLayout: true,
  unicodeHighlight: { ambiguousCharacters: true, invisibleCharacters: true },
};

/** How often an open file is checked for changes made outside Spectra. */
const POLL_MS = 2000;

type Mode = "review" | "edit" | "diff";

/**
 * One source panel. Review is read-only. Editing is explicit (Edit), saves
 * only on Save / Ctrl+S, and is refused by the core if the file changed on
 * disk in the meantime, so an agent's or another editor's change is never
 * silently overwritten: the user compares, reloads or deliberately overwrites.
 */
function SourceEditor({
  path,
  initial,
  on_close,
  on_keep,
}: {
  path: string;
  initial: SourceFile;
  on_close: () => void;
  on_keep?: () => void;
}) {
  const repoId = useSpectra((s) => s.repoId);
  const [zoom, set_zoom] = useState(false);
  const root = useSpectra((s) => s.model?.scene.repo.root);
  function locate() {
    const state = useSpectra.getState();
    const index = state.model?.byPath.get(path);
    if (index !== undefined) {
      state.select(index);
      state.focus_node(index);
    }
  }
  const human_edited = useAgents((s) => s.human_edited);
  // Unsaved edits survive remounts (moved beside, reopened, other layouts).
  const key = draft_key(repoId ?? "", path);
  const [restored] = useState(() => get_draft(key));
  const [base, set_base] = useState(restored?.base ?? initial); // what is on disk, as last loaded/saved
  const [draft, set_draft] = useState(restored?.text ?? initial.text);
  const [mode, set_mode] = useState<Mode>(restored ? "edit" : "review");
  const [disk, set_disk] = useState<SourceFile | null>(null); // a newer version found on disk while editing
  const [compareDisk, set_compare_disk] = useState(false);
  const [note, set_note] = useState<string | null>(
    restored ? "Restored your unsaved changes." : null,
  );
  const [error, set_error] = useState<string | null>(null);
  const [saving, set_saving] = useState(false);
  const dirty = draft !== base.text;
  // What changed in it, in place of its text: another way to read it, so not while editing.
  const asked = useSpectra((s) => s.comparing === path) && !!repoId;
  const comparing = asked && mode === "review";
  /** Leave the text, or what changed in it, for an editor. */
  const edit_in = (next: "edit" | "diff") => {
    if (asked) useSpectra.getState().compare(null);
    set_mode(next);
  };
  // Asked for from a menu while it is being edited: shown when nothing is unsaved, else said why not.
  useEffect(() => {
    if (!asked || mode === "review") return;
    if (dirty) {
      useSpectra.getState().compare(null);
      set_note("Save or discard your changes to see what changed.");
    } else set_mode("review");
  }, [asked, mode, dirty]);
  useEffect(() => keep_draft(key, base, draft), [key, base, draft]);
  const close_now = () => {
    if (comparing) useSpectra.getState().compare(null);
    clear_draft(key);
    on_close();
  };
  const state = useRef({ dirty, base, saving });
  state.current = { dirty, base, saving };

  const [objective, set_objective] = useState("");
  const [executing, set_executing] = useState(false);
  const [planning, set_planning] = useState(false);
  const agent = useAgents((s) => s.agent);
  const slot = useAgents((s) => s.slot);
  async function execute() {
    if (!repoId || dirty || saving || executing || disk) return;
    set_executing(true);
    set_error(null);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const candidate = await invoke<string>("execute_task", {
        repoId,
        task: {
          path,
          version: base.version,
          goal: objective,
          agent: agent === "codex" ? "codex" : "claude",
          slot,
        },
      });
      const current = state.current;
      if (
        current.dirty ||
        current.saving ||
        current.base.version !== base.version
      )
        throw Error(
          "Local edits preserved. Run again against the latest saved file.",
        );
      set_draft(candidate);
      set_compare_disk(false);
      edit_in("diff");
      set_planning(false);
      set_objective("");
      set_note(
        "Untrusted agent draft. Test process exited successfully. Review code and tests before saving.",
      );
    } catch (e) {
      set_error(
        e instanceof Error
          ? e.message
          : typeof e === "string"
            ? e
            : JSON.stringify(e),
      );
    } finally {
      set_executing(false);
    }
  }

  async function compare_checkpoint() {
    if (!repoId || dirty || saving) return;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const prior = await invoke<string>("checkpoint", {
        repoId,
        path,
        version: base.version,
      });
      const current = state.current;
      if (
        current.saving ||
        current.dirty ||
        current.base.version !== base.version
      )
        throw Error(
          "Editor changed. Review your draft before loading a checkpoint.",
        );
      set_draft(prior);
      set_compare_disk(false);
      edit_in("diff");
      set_note(
        "Previous local save loaded as an unsaved comparison. Inspect before saving.",
      );
    } catch (reason) {
      set_error(String(reason));
    }
  }

  // External change detection.
  useEffect(() => {
    if (!repoId) return;
    let alive = true;
    const tick = async () => {
      const cur = state.current;
      if (cur.saving) return;
      const v = await bridge.source_version(repoId, path).catch(() => null);
      if (!alive || v === null || v === cur.base.version) return;
      const fresh = await bridge.read_source(repoId, path).catch(() => null);
      if (!alive || !fresh) return;
      if (state.current.dirty) set_disk(fresh);
      else {
        set_base(fresh);
        set_draft(fresh.text);
        set_note("Updated from disk.");
      }
    };
    const id = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [repoId, path]);

  const save = useCallback(
    async (expected: string) => {
      if (!repoId) return;
      set_saving(true);
      set_error(null);
      try {
        const submitted = draft;
        const saved = await bridge.write_source(
          repoId,
          path,
          submitted,
          expected,
        );
        set_base(saved);
        // Keystrokes typed while the save was in flight stay as unsaved edits.
        set_draft((cur) => (cur === submitted ? saved.text : cur));
        set_disk(null);
        set_compare_disk(false);
        set_note("Saved.");
        human_edited(path);
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        if (msg.includes("changed on disk")) {
          const fresh = await bridge.read_source(repoId, path).catch(() => null);
          if (fresh) set_disk(fresh);
        } else set_error(msg);
      } finally {
        set_saving(false);
      }
    },
    [repoId, path, draft, human_edited],
  );

  // Destructive choices are confirmed inline: native dialogs are not shown
  // consistently by every platform's webview.
  const [ask, set_ask] = useState<{
    message: string;
    label: string;
    run: () => void;
  } | null>(null);
  const confirm_then = (message: string, label: string, run: () => void) =>
    dirty ? set_ask({ message, label, run }) : run();

  const discard_now = () => {
    set_draft(base.text);
    set_mode("review");
    set_disk(null);
    set_compare_disk(false);
  };

  const discard = () =>
    confirm_then(
      `Discard your unsaved changes to ${path}?`,
      "Discard changes",
      discard_now,
    );

  const reload_now = () => {
    if (!disk) return;
    set_base(disk);
    set_draft(disk.text);
    set_disk(null);
    set_compare_disk(false);
  };
  const reload_from_disk = () =>
    confirm_then(
      "Replace your unsaved changes with the version on disk?",
      "Reload from disk",
      reload_now,
    );

  // The editor registers Ctrl+S once, at mount: route it through a ref so it
  // always saves the current draft, never the text from the first render.
  const saveRef = useRef(save);
  saveRef.current = save;
  // Show a location chosen in the problems list (path, line and column).
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const revealed = useRef(0);
  const highlight = useRef<monaco.editor.IEditorDecorationsCollection | null>(
    null,
  );
  const reveal = useDiagnostics((s) => s.reveal);
  const apply_reveal = useCallback(() => {
    const ed = editorRef.current;
    const r = useDiagnostics.getState().reveal;
    if (!ed || !r || r.path !== path || r.seq === revealed.current) return;
    revealed.current = r.seq;
    ed.revealLineInCenter(r.line);
    ed.setPosition({ lineNumber: r.line, column: r.column });
    highlight.current?.clear();
    if (r.mark === false) return;
    highlight.current = ed.createDecorationsCollection([
      {
        range: new monaco.Range(r.line, 1, r.line, 1),
        options: {
          isWholeLine: true,
          className: "source-reveal-line",
          linesDecorationsClassName: "source-reveal-glyph",
        },
      },
    ]);
  }, [path]);
  useEffect(apply_reveal, [reveal, apply_reveal]);

  // Breakpoints (gutter) and the paused line, for debuggable source files in the desktop app.
  const debuggable =
    bridge.kind === "tauri" &&
    !!repoId &&
    (path.endsWith(".py") ||
      NATIVE_SOURCE.test(path) ||
      GO_SOURCE.test(path) ||
      JS_SOURCE.test(path));
  const lines = useDebug((s) =>
    repoId ? s.breakpoints.get(bp_key(repoId, path)) : undefined,
  );
  const here = useDebug((s) => {
    const c = current_line(s.session);
    return c && c.repoId === repoId && c.path === path ? c.line : null;
  });
  const [mounted, set_mounted] = useState(0);
  const debugMarks = useRef<monaco.editor.IEditorDecorationsCollection | null>(
    null,
  );
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !debuggable) return;
    debugMarks.current?.clear();
    debugMarks.current = ed.createDecorationsCollection([
      ...(lines ?? []).map((line) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: "debug-breakpoint",
          glyphMarginHoverMessage: { value: "Breakpoint (click to remove)" },
          stickiness: 1,
        },
      })),
      ...(here
        ? [
            {
              range: new monaco.Range(here, 1, here, 1),
              options: {
                isWholeLine: true,
                className: "debug-current-line",
                glyphMarginClassName: "debug-current-glyph",
              },
            },
          ]
        : []),
    ]);
    if (here) ed.revealLineInCenterIfOutsideViewport(here);
  }, [lines, here, debuggable, mounted]);

  const on_mount: OnMount = (editor, m) => {
    editorRef.current = editor;
    set_mounted((n) => n + 1);
    if (debuggable)
      editor.onMouseDown((e) => {
        if (
          e.target.type !== m.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
          !e.target.position
        )
          return;
        useDebug.getState().toggle(repoId!, path, e.target.position.lineNumber);
      });
    editor.onDidDispose(() => {
      if (editorRef.current === editor) editorRef.current = null;
    });
    apply_reveal();
    if (repoId) watch_context(editor, repoId, path);
    // In the editor's own context menu (right-click or Shift+F10): Spectra's agent actions for the
    // selection, or for the cursor's line when nothing is selected.
    editor.addAction({
      id: "spectra.askAgent",
      label: "Ask an agent about this…",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 0,
      run: (ed) => {
        const model = ed.getModel();
        const sel = ed.getSelection();
        if (!model || !sel) return;
        const range = sel.isEmpty()
          ? model
              .getFullModelRange()
              .setStartPosition(sel.startLineNumber, 1)
              .setEndPosition(
                sel.startLineNumber,
                model.getLineMaxColumn(sel.startLineNumber),
              )
          : sel;
        const text = model.getValueInRange(range);
        const at = ed.getScrolledVisiblePosition(range.getStartPosition());
        const box = ed.getDomNode()?.getBoundingClientRect();
        const x = (box?.left ?? 0) + (at?.left ?? 0) + 40;
        const y = (box?.top ?? 0) + (at?.top ?? 0) + (at?.height ?? 18);
        useContextMenu
          .getState()
          .open(
            x,
            y,
            `Lines in ${path}`,
            code_menu(path, range.startLineNumber, range.endLineNumber, text),
          );
      },
    });
    editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => {
      const cur = state.current;
      if (cur.dirty && !cur.saving) void saveRef.current(cur.base.version);
    });
  };

  useEffect(() => {
    if (!note) return;
    const id = window.setTimeout(() => set_note(null), 2500);
    return () => window.clearTimeout(id);
  }, [note]);

  const canEdit = base.editable && bridge.canWrite;
  // Chosen in the composer or a menu; the request is for this file or for none.
  const wanted = useAsks((s) => s.task);
  useEffect(() => {
    // Another file may be on screen beside while this one loads: only its own editor takes the request.
    if (wanted !== path) return;
    useAsks.setState({ task: null });
    if (!canEdit) set_note("The isolated task needs a file that can be edited here.");
    else set_planning(true);
  }, [wanted, path, canEdit]);
  const editReason = !bridge.canWrite
    ? "Saving needs the Spectra desktop app"
    : !base.editable
      ? "This file cannot be edited here (binary, over 2 MB, not UTF-8, a symbolic link or inside .git)"
      : "Edit this file";

  return (
    <section
      className={`source${zoom ? " is-expanded" : ""}${dirty ? " is-dirty" : ""}`}
      aria-label={`Source of ${path}`}
    >
      <header className="source__head">
        <span
          className={`mode-pill${mode !== "review" ? " mode-pill--edit" : ""}`}
        >
          {comparing
            ? "What changed"
            : mode === "review"
            ? "Review"
            : mode === "edit"
              ? "Editing"
              : "Changes"}
        </span>
        <button
          className="mono source__path"
          onClick={locate}
          title={root + " · Locate " + path}
        >
          {path}
          {dirty ? " •" : ""}
        </button>
        <button
          className="icon-btn"
          aria-label={zoom ? "Restore grid" : "Expand file"}
          onClick={() => set_zoom(!zoom)}
        >
          {zoom ? "−" : "⤢"}
        </button>
        {base.truncated && (
          <span className="badge badge--modified">truncated at 2 MB</span>
        )}
        {bridge.kind === "tauri" && repoId && (
          <LanguageServer repoId={repoId} language={language_for(path)} />
        )}
        {debuggable && (
          <DebugButton
            repoId={repoId!}
            path={path}
            disabled={dirty || saving}
          />
        )}
        {mode === "review" && repoId && !base.binary && (
          <button
            className="btn btn--ghost"
            aria-pressed={comparing}
            title="Compare this file with the last commit, or see one of its changes"
            onClick={() =>
              useSpectra.getState().compare(comparing ? null : path)
            }
          >
            What changed
          </button>
        )}
        {mode === "review" ? (
          <button
            className="btn btn--ghost"
            onClick={() => edit_in("edit")}
            disabled={!canEdit}
            title={editReason}
          >
            Edit
          </button>
        ) : (
          <>
            <button
              className="btn btn--ghost"
              onClick={() => edit_in(mode === "diff" ? "edit" : "diff")}
              disabled={!dirty && mode !== "diff"}
            >
              {mode === "diff" ? "Back to editing" : "Review changes"}
            </button>
            <button className="btn btn--ghost" onClick={discard}>
              Discard
            </button>
            <button
              className="btn btn--primary"
              onClick={() => void save(base.version)}
              disabled={!dirty || saving}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </>
        )}
        {bridge.canWrite && canEdit && path.endsWith(".py") && (
          <button
            className="btn"
            disabled={dirty || saving || !!disk || executing}
            onClick={() => set_planning(!planning)}
          >
            {executing ? "Running…" : "Controlled task"}
          </button>
        )}
        {bridge.canWrite && canEdit && !dirty && !saving && (
          <button
            className="icon-btn"
            onClick={() => void compare_checkpoint()}
            aria-label="Compare previous local save"
            title="Compare previous local save"
          >
            ↶
          </button>
        )}
        {on_keep && (
          <button
            className="icon-btn"
            onClick={on_keep}
            aria-label="Keep this file open beside the next one"
            title="Keep open beside the next file"
          >
            ⫽
          </button>
        )}
        <button
          className="icon-btn"
          onClick={() =>
            confirm_then(
              `Close ${path} and discard unsaved changes?`,
              "Close and discard",
              close_now,
            )
          }
          aria-label={`Close ${path}`}
        >
          ×
        </button>
      </header>
      {disk && (
        <div className="source__banner" role="alert">
          <span>This file changed on disk while you were editing.</span>
          <button
            className="btn btn--ghost"
            onClick={() => set_compare_disk((c) => !c)}
          >
            {compareDisk ? "Hide comparison" : "Compare"}
          </button>
          <button className="btn btn--ghost" onClick={reload_from_disk}>
            Reload from disk
          </button>
          <button
            className="btn btn--ghost"
            onClick={() =>
              set_ask({
                message: "Overwrite the version on disk with your edits?",
                label: "Overwrite",
                run: () => void save(disk.version),
              })
            }
          >
            Overwrite with mine
          </button>
        </div>
      )}
      {ask && (
        <div
          className="source__banner source__banner--confirm"
          role="alertdialog"
          aria-label={ask.message}
        >
          <span>{ask.message}</span>
          <button
            className="btn btn--primary"
            onClick={() => {
              set_ask(null);
              ask.run();
            }}
          >
            {ask.label}
          </button>
          <button
            className="btn btn--ghost"
            onClick={() => set_ask(null)}
            autoFocus
          >
            Cancel
          </button>
        </div>
      )}
      {planning && (
        <div className="source__banner">
          <label>
            Supervised · {agent} #{slot} · paid API · single-file Python with
            unittest
            <input
              aria-label="Coding objective"
              maxLength={320}
              disabled={executing}
              value={objective}
              onChange={(e) => set_objective(e.target.value)}
            />
          </label>
          <button
            className="btn"
            disabled={
              !objective.trim() || dirty || saving || !!disk || executing
            }
            onClick={() => void execute()}
          >
            {executing ? "Stop in Guardian" : "Review scope"}
          </button>
        </div>
      )}
      {(note || error) && (
        <div className={`source__note${error ? " source__note--error" : ""}`}>
          {error ?? note}
        </div>
      )}
      <div className="source__body">
        {comparing ? (
          <Suspense fallback={<div className="source__msg">Loading…</div>}>
            <WhatChanged repoId={repoId!} path={path} text={base.text} />
          </Suspense>
        ) : base.binary ? (
          <div className="source__msg">Binary file — not displayed.</div>
        ) : compareDisk && disk ? (
          <DiffEditor
            original={disk.text}
            modified={draft}
            language={language_for(path)}
            theme="spectra-obsidian"
            options={{
              ...EDITOR_OPTIONS,
              readOnly: true,
              renderSideBySide: false,
            }}
          />
        ) : mode === "diff" ? (
          <DiffEditor
            original={base.text}
            modified={draft}
            language={language_for(path)}
            theme="spectra-obsidian"
            options={{
              ...EDITOR_OPTIONS,
              readOnly: true,
              renderSideBySide: false,
            }}
          />
        ) : (
          <Editor
            path={repoId ? model_path(repoId, path) : undefined}
            beforeMount={() => repoId && release_for_editor(repoId, path)}
            value={draft}
            language={language_for(path)}
            theme="spectra-obsidian"
            onMount={on_mount}
            onChange={(v) => mode === "edit" && set_draft(v ?? "")}
            options={{
              ...EDITOR_OPTIONS,
              glyphMargin: debuggable,
              readOnly: mode !== "edit",
              domReadOnly: mode !== "edit",
            }}
          />
        )}
      </div>
    </section>
  );
}

/**
 * Recently opened files of the active source view. Switching keeps unsaved
 * edits (they live in the draft store). A tab with unsaved edits cannot be
 * removed from here: open it, then save or discard.
 */
function Tabs({ active }: { active: string }) {
  useDraftsVersion(); // Unsaved markers and the × follow edits, saves and discards.
  const tabs = useSpectra((s) => s.tabs);
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const close_tab = useSpectra((s) => s.close_tab);
  const beside = useSpectra((s) => s.beside);
  const shown = tabs.filter(
    (t) => model?.byPath.has(t) && !beside.some((b) => b.path === t),
  );
  // One tab is only worth showing when it is not the file in view (a way back to it).
  if (shown.length === 0 || (shown.length === 1 && shown[0] === active))
    return null;
  const open = (path: string) => {
    const s = useSpectra.getState();
    const i = s.model?.byPath.get(path);
    if (i === undefined) return;
    s.select(i);
    void s.open_source(i, (repo, file) => bridge.read_source(repo, file));
  };
  return (
    <div className="source-tabs" role="tablist" aria-label="Open files">
      {shown.map((t) => {
        const unsaved = !!get_draft(draft_key(repoId ?? "", t));
        const name = t.split("/").pop();
        return (
          <div
            key={t}
            className={`source-tab${t === active ? " is-active" : ""}`}
            role="presentation"
          >
            <button
              role="tab"
              aria-selected={t === active}
              title={t}
              onClick={() => open(t)}
            >
              {name}
              {unsaved ? " •" : ""}
            </button>
            <button
              className="source-tab__x"
              aria-label={`Remove ${name} from tabs`}
              disabled={unsaved}
              title={
                unsaved
                  ? "Unsaved changes: save or discard them first"
                  : "Remove from tabs"
              }
              onClick={() => {
                // The active editor's edits may be newer than this render.
                if (!get_draft(draft_key(repoId ?? "", t))) close_tab(t);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The active source view plus any files kept open beside it, at equal widths. */
export default function SourcePanel() {
  const source = useSpectra((s) => s.source);
  const beside = useSpectra((s) => s.beside);
  const set_source = useSpectra((s) => s.set_source);
  const keep_beside = useSpectra((s) => s.keep_beside);
  const close_beside = useSpectra((s) => s.close_beside);
  const debugging = useDebug((s) => !!s.session);
  const count = beside.length + Number(!!source);
  if (!count) return null;
  const grid = (
    <div
      className="source-grid"
      style={{
        gridTemplateColumns: `repeat(${source_columns(count)}, minmax(${count === 1 ? 0 : 420}px, 1fr))`,
      }}
    >
      {beside.map((b) => (
        <SourceEditor
          key={`${b.repoId}:${b.path}`}
          path={b.path}
          initial={b.file!}
          on_close={() => close_beside(b.path)}
        />
      ))}
      {source && (
        <div className="source-slot">
          <Tabs active={source.path} />
          {source.loading && <div className="source__msg">Loading…</div>}
          {source.error && (
            <div className="source__msg source__msg--error">{source.error}</div>
          )}
          {source.file && (
            <SourceEditor
              key={`${source.repoId}:${source.path}:${source.requestId}`}
              path={source.path}
              initial={source.file}
              on_close={() => set_source(null)}
              on_keep={
                beside.some((b) => b.path === source.path)
                  ? undefined
                  : keep_beside
              }
            />
          )}
        </div>
      )}
    </div>
  );
  if (!debugging) return grid;
  return (
    <div className="source-stack">
      {grid}
      <DebugPanel />
    </div>
  );
}
