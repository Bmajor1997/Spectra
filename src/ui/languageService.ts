/**
 * Code intelligence for TypeScript and JavaScript through Monaco's built-in,
 * in-process language service. Nothing is installed or launched: related files
 * are read through the same read-only bridge as the source panel and given to
 * the service so hover, go to definition and references work across them.
 * Python, Rust, Go and C/C++ can use an installed language server (lspClient.ts);
 * other languages keep syntax highlighting only.
 */
import * as monaco from 'monaco-editor';
import { bridge } from '../bridge';
import { useDiagnostics } from '../state/diagnostics';
import { draft_key, get_draft } from '../state/drafts';
import { import_specifiers, is_script, resolve_import } from '../state/imports';
import { useSpectra } from '../state/store';

const ts = monaco.typescript;
const MAX_FILES = 80;
const MAX_DEPTH = 3;
const MAX_BYTES = 512 * 1024;
const FRESH_MS = 15_000;

let configured = false;

/** Set compiler options, diagnostics and the cross-file opener once. */
export function setup_languages(): void {
  if (configured) return;
  configured = true;
  const compilerOptions: monaco.typescript.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    allowNonTsExtensions: true,
    esModuleInterop: true,
    skipLibCheck: true,
    noEmit: true,
  };
  for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
    d.setCompilerOptions(compilerOptions);
    // Spectra cannot load a project's packages or tsconfig, so type errors here
    // would be guesses. Syntax errors are certain; the repository's own checks
    // remain the source of truth for types.
    d.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false, noSuggestionDiagnostics: true });
    // Rename would edit files that are not open and never save them: off.
    d.setModeConfiguration({
      completionItems: true,
      hovers: true,
      documentSymbols: true,
      definitions: true,
      references: true,
      documentHighlights: true,
      rename: false,
      diagnostics: true,
      documentRangeFormattingEdits: true,
      signatureHelp: true,
      onTypeFormattingEdits: true,
      codeActions: true,
      inlayHints: true,
    });
  }
  // Go to definition in another file opens it in Spectra at that location.
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, at) {
      const target = parse_model_uri(resource);
      const spectra = useSpectra.getState();
      if (!target || target.repoId !== spectra.repoId || spectra.model?.byPath.get(target.path) === undefined) return false;
      const line = at ? ('startLineNumber' in at ? at.startLineNumber : at.lineNumber) : 1;
      const column = at ? ('startColumn' in at ? at.startColumn : at.column) : 1;
      useDiagnostics.getState().show_at(target.path, line, column);
      return true;
    },
  });
}

/** The model URI of a repository file: file:///<repoId>/<path>. */
export function model_path(repoId: string, path: string): string {
  return monaco.Uri.from({ scheme: 'file', path: `/${repoId}/${path}` }).toString();
}

function parse_model_uri(uri: monaco.Uri): { repoId: string; path: string } | null {
  if (uri.scheme !== 'file') return null;
  const m = /^\/([^/]+)\/(.+)$/.exec(uri.path);
  return m ? { repoId: m[1], path: m[2] } : null;
}

interface Context {
  libs: monaco.IDisposable[];
  text: string;
  /** When the text was last read from disk. */
  at: number;
  /** When a loaded file last needed it (least recently used leaves first). */
  used: number;
}

let contextRepo: string | null = null;
const context = new Map<string, Context>();

const has_editor = (uri: string) => monaco.editor.getEditors().some((e) => e.getModel()?.uri.toString() === uri);

function drop_context(uri: string): void {
  context.get(uri)?.libs.forEach((l) => l.dispose());
  context.delete(uri);
}

/** Make room for one more file by dropping the least recently used ones. */
function drop_oldest(): void {
  const byUse = [...context.entries()].sort((a, b) => a[1].used - b[1].used);
  for (const [uri] of byUse) {
    if (context.size < MAX_FILES) return;
    drop_context(uri);
  }
}

function add_libs(uri: string, text: string, at: number): void {
  if (!context.has(uri)) drop_oldest();
  drop_context(uri);
  const libs = [ts.typescriptDefaults.addExtraLib(text, uri), ts.javascriptDefaults.addExtraLib(text, uri)];
  context.set(uri, { libs, text, at, used: Date.now() });
}

function switch_repo(repoId: string): void {
  if (contextRepo === repoId) return;
  for (const uri of [...context.keys()]) drop_context(uri);
  // Models created to show a definition or reference of the previous repository.
  if (contextRepo) {
    const prefix = model_path(contextRepo, '');
    for (const m of monaco.editor.getModels()) {
      const uri = m.uri.toString();
      if (uri.startsWith(prefix) && !has_editor(uri)) m.dispose();
    }
  }
  contextRepo = repoId;
}

/**
 * Before an editor opens a file: the file becomes an editor model, so remove
 * its read-only context copy and any model left from a definition preview.
 * Only one Spectra editor shows a file, so a model already at this URI can only
 * belong to a preview (peek) and may hold older text or another language.
 */
export function release_for_editor(repoId: string, path: string): void {
  const uri = model_path(repoId, path);
  drop_context(uri);
  monaco.editor.getModel(monaco.Uri.parse(uri))?.dispose();
}

/**
 * After an editor closes a file, keep its last text visible to the language
 * service, so other open files that import it still resolve it.
 */
export function retain_after_editor(repoId: string, path: string, text: string): void {
  if (!is_script(path) || contextRepo !== repoId || text.length > MAX_BYTES) return;
  const uri = model_path(repoId, path);
  // The editor disposes its model as it unmounts; add the copy after that.
  window.setTimeout(() => {
    if (contextRepo !== repoId || has_editor(uri) || monaco.editor.getModel(monaco.Uri.parse(uri))) return;
    add_libs(uri, text, 0); // Read from disk again the next time it is needed.
  }, 0);
}

/**
 * Give the language service the files a script imports, up to MAX_DEPTH
 * levels and MAX_FILES files (least recently used leave first), read as they
 * are on disk and re-read when older than FRESH_MS. Files open in an editor are
 * already visible to it, unsaved edits included.
 */
export async function load_context(repoId: string, path: string, text: string): Promise<void> {
  if (!is_script(path)) return;
  switch_repo(repoId);
  const known = useSpectra.getState().model?.byPath;
  if (!known) return;
  const seen = new Set([path]);
  let frontier: { path: string; text: string }[] = [{ path, text }];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const next: { path: string; text: string }[] = [];
    for (const from of frontier) {
      for (const spec of import_specifiers(from.text)) {
        if (seen.size > MAX_FILES) return;
        const target = resolve_import(from.path, spec, (p) => known.has(p));
        if (!target || seen.has(target)) continue;
        seen.add(target);
        const loaded = await add_context(repoId, target);
        if (contextRepo !== repoId) return; // Repository switched meanwhile.
        if (loaded !== null) next.push({ path: target, text: loaded });
      }
    }
    frontier = next;
  }
}

async function add_context(repoId: string, path: string): Promise<string | null> {
  const uri = model_path(repoId, path);
  if (has_editor(uri)) return monaco.editor.getModel(monaco.Uri.parse(uri))?.getValue() ?? null;
  const have = context.get(uri);
  if (have) have.used = Date.now();
  // Unsaved edits in a closed tab are what the user is working with: prefer them to the disk.
  // Kept with time 0, so the draft is checked again next time (it may be saved or discarded).
  const draft = get_draft(draft_key(repoId, path));
  if (draft) {
    if (have?.text !== draft.text) {
      monaco.editor.getModel(monaco.Uri.parse(uri))?.dispose();
      add_libs(uri, draft.text, 0);
    }
    return draft.text;
  }
  if (have && Date.now() - have.at < FRESH_MS) return have.text;
  const file = await bridge.read_source(repoId, path).catch(() => null);
  // Repository switched, or the file opened in an editor, while it was read.
  if (contextRepo !== repoId || has_editor(uri)) return null;
  if (!file || file.binary || file.truncated || file.text.length > MAX_BYTES) return null;
  const current = context.get(uri);
  if (current && current.text === file.text) {
    current.at = Date.now();
    return current.text;
  }
  // A preview (peek) model would shadow the new text: drop it first.
  monaco.editor.getModel(monaco.Uri.parse(uri))?.dispose();
  add_libs(uri, file.text, Date.now());
  return file.text;
}
