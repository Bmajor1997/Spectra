/**
 * Code intelligence for TypeScript and JavaScript through Monaco's built-in,
 * in-process language service. Nothing is installed or launched: related files
 * are read through the same read-only bridge as the source panel and given to
 * the service so hover, go to definition and references work across them.
 * Other languages keep syntax highlighting only.
 */
import * as monaco from 'monaco-editor';
import { bridge } from '../bridge';
import { useDiagnostics } from '../state/diagnostics';
import { importSpecifiers, isScript, resolveImport } from '../state/imports';
import { useSpectra } from '../state/store';

const ts = monaco.typescript;
const MAX_FILES = 80;
const MAX_DEPTH = 3;
const MAX_BYTES = 512 * 1024;
const FRESH_MS = 15_000;

let configured = false;

/** Set compiler options, diagnostics and the cross-file opener once. */
export function setupLanguages(): void {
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
      const target = locate(resource);
      const spectra = useSpectra.getState();
      if (!target || target.repoId !== spectra.repoId || spectra.model?.byPath.get(target.path) === undefined) return false;
      const line = at ? ('startLineNumber' in at ? at.startLineNumber : at.lineNumber) : 1;
      const column = at ? ('startColumn' in at ? at.startColumn : at.column) : 1;
      useDiagnostics.getState().showAt(target.path, line, column);
      return true;
    },
  });
}

/** The model URI of a repository file: file:///<repoId>/<path>. */
export function modelPath(repoId: string, path: string): string {
  return monaco.Uri.from({ scheme: 'file', path: `/${repoId}/${path}` }).toString();
}

function locate(uri: monaco.Uri): { repoId: string; path: string } | null {
  if (uri.scheme !== 'file') return null;
  const m = /^\/([^/]+)\/(.+)$/.exec(uri.path);
  return m ? { repoId: m[1], path: m[2] } : null;
}

interface Context {
  libs: monaco.IDisposable[];
  text: string;
  at: number;
}

let contextRepo: string | null = null;
const context = new Map<string, Context>();

const attached = (uri: string) => monaco.editor.getEditors().some((e) => e.getModel()?.uri.toString() === uri);

function dropContext(uri: string): void {
  context.get(uri)?.libs.forEach((l) => l.dispose());
  context.delete(uri);
}

function switchRepo(repoId: string): void {
  if (contextRepo === repoId) return;
  for (const uri of [...context.keys()]) dropContext(uri);
  // Models created to show a definition or reference of the previous repository.
  if (contextRepo) {
    const prefix = modelPath(contextRepo, '');
    for (const m of monaco.editor.getModels()) {
      const uri = m.uri.toString();
      if (uri.startsWith(prefix) && !attached(uri)) m.dispose();
    }
  }
  contextRepo = repoId;
}

/**
 * Before an editor opens a file: the file becomes an editor model, so remove
 * its read-only context copy and any model left from a definition preview,
 * which may hold older text than the editor is about to show.
 */
export function releaseForEditor(repoId: string, path: string): void {
  const uri = modelPath(repoId, path);
  dropContext(uri);
  const stale = monaco.editor.getModel(monaco.Uri.parse(uri));
  if (stale && !attached(uri)) stale.dispose();
}

/**
 * Give the language service the files a script imports, up to MAX_DEPTH
 * levels and MAX_FILES files, read as they are on disk. Files open in an
 * editor are already visible to it, unsaved edits included.
 */
export async function loadContext(repoId: string, path: string, text: string): Promise<void> {
  if (!isScript(path)) return;
  switchRepo(repoId);
  const known = useSpectra.getState().model?.byPath;
  if (!known) return;
  const seen = new Set([path]);
  let frontier: { path: string; text: string }[] = [{ path, text }];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const next: { path: string; text: string }[] = [];
    for (const from of frontier) {
      for (const spec of importSpecifiers(from.text)) {
        const target = resolveImport(from.path, spec, (p) => known.has(p));
        if (!target || seen.has(target)) continue;
        seen.add(target);
        const loaded = await addContext(repoId, target);
        if (contextRepo !== repoId) return; // Repository switched meanwhile.
        if (loaded !== null) next.push({ path: target, text: loaded });
      }
    }
    frontier = next;
  }
}

async function addContext(repoId: string, path: string): Promise<string | null> {
  const uri = modelPath(repoId, path);
  if (attached(uri)) return monaco.editor.getModel(monaco.Uri.parse(uri))?.getValue() ?? null;
  const have = context.get(uri);
  if (have && Date.now() - have.at < FRESH_MS) return have.text;
  if (!have && context.size >= MAX_FILES) return null;
  const file = await bridge.readSource(repoId, path).catch(() => null);
  if (!file || file.binary || file.truncated || file.text.length > MAX_BYTES) return null;
  if (have && have.text === file.text) {
    have.at = Date.now();
    return have.text;
  }
  if (attached(uri)) return null; // Opened while it was being read.
  releaseForEditor(repoId, path); // Also drops a preview model holding the older text.
  const libs = [ts.typescriptDefaults.addExtraLib(file.text, uri), ts.javascriptDefaults.addExtraLib(file.text, uri)];
  context.set(uri, { libs, text: file.text, at: Date.now() });
  return file.text;
}
