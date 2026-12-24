/**
 * Code intelligence from a language server the user already has on PATH
 * (Pyright, rust-analyzer, gopls, clangd). Nothing is installed: Spectra
 * only lists what it finds, and starting a server needs Guardian's native
 * approval for the repository. The native side relays a read-only subset of
 * the protocol (see src-tauri/src/lsp.rs): hover, go to definition,
 * references and the server's diagnostics. Edits proposed by a server are
 * refused there, never applied.
 */
import * as monaco from 'monaco-editor';
import { create } from 'zustand';
import { bridge } from '../bridge';

export interface ServerInfo {
  id: string;
  name: string;
  languages: string[];
  note: string;
  found: boolean;
}

type Status = 'starting' | 'running' | 'stopped' | 'failed';
interface Session {
  id: number;
  repoId: string;
  server: string;
  status: Status;
  error?: string;
}

interface LspState {
  servers: ServerInfo[] | null;
  /** By `${repoId}/${serverId}`. */
  sessions: Map<string, Session>;
  load(): Promise<void>;
  start(repoId: string, server: string): Promise<void>;
  stop(repoId: string, server: string): Promise<void>;
}

const REQUEST_MS = 10_000;
const CHANGE_MS = 300;
const session_key = (repoId: string, server: string) => `${repoId}/${server}`;

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
}

let rpc = 0;
const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>();
/** Documents open in a session: model URI → version. */
const opened = new Map<number, Map<string, number>>();

function send(session: number, message: Record<string, unknown>) {
  return invoke<void>('lsp_send', { session, message: { jsonrpc: '2.0', ...message } });
}

function request<T>(session: number, method: string, params: unknown): Promise<T> {
  const id = ++rpc;
  const slot = `${session}:${id}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(slot);
      void send(session, { method: '$/cancelRequest', params: { id } }).catch(() => {});
      reject(Error(`${method} timed out`));
    }, REQUEST_MS);
    pending.set(slot, {
      resolve: (v) => (window.clearTimeout(timer), resolve(v as T)),
      reject: (e) => (window.clearTimeout(timer), reject(e)),
    });
    send(session, { id, method, params }).catch((e) => {
      pending.delete(slot);
      window.clearTimeout(timer);
      reject(e instanceof Error ? e : Error(String(e)));
    });
  });
}

export const useLsp = create<LspState>((set, get) => {
  const update_session = (k: string, s: Partial<Session> | null) => {
    const sessions = new Map(get().sessions);
    if (s === null) sessions.delete(k);
    else sessions.set(k, { ...(sessions.get(k) as Session), ...s });
    set({ sessions });
  };
  return {
    servers: null,
    sessions: new Map(),
    async load() {
      if (bridge.kind !== 'tauri' || get().servers) return;
      set({ servers: await invoke<ServerInfo[]>('lsp_servers').catch(() => []) });
    },
    async start(repoId, server) {
      const k = session_key(repoId, server);
      if (get().sessions.get(k)?.status === 'running' || get().sessions.get(k)?.status === 'starting') return;
      await listen();
      update_session(k, { id: 0, repoId, server, status: 'starting', error: undefined });
      try {
        const id = await invoke<number>('lsp_start', { repoId, server });
        update_session(k, { id });
        await request(id, 'initialize', {
          processId: null,
          clientInfo: { name: 'Spectra' },
          capabilities: {
            textDocument: {
              synchronization: { didSave: false, dynamicRegistration: false },
              hover: { contentFormat: ['markdown', 'plaintext'] },
              definition: { linkSupport: false },
              references: {},
              publishDiagnostics: { relatedInformation: false },
            },
            workspace: { configuration: true, workspaceFolders: true, applyEdit: false },
          },
        });
        await send(id, { method: 'initialized', params: {} });
        opened.set(id, new Map());
        update_session(k, { status: 'running' });
        for (const model of monaco.editor.getModels()) follow_model(model);
      } catch (e) {
        // Started but did not initialize (timed out or refused): stop it, so a retry starts a
        // fresh process instead of reusing this one.
        const id = get().sessions.get(k)?.id;
        if (id) {
          await invoke('lsp_stop', { repoId, session: id }).catch(() => {});
          clear_markers(id);
          opened.delete(id);
        }
        update_session(k, { id: 0, status: 'failed', error: e instanceof Error ? e.message : String(e) });
      }
    },
    async stop(repoId, server) {
      const k = session_key(repoId, server);
      const s = get().sessions.get(k);
      if (!s) return;
      await invoke('lsp_stop', { repoId, session: s.id || null }).catch(() => {});
      clear_markers(s.id);
      opened.delete(s.id);
      update_session(k, null);
    },
  };
});

/** Running session for a model's repository and language, if any. */
function session_for(model: monaco.editor.ITextModel): Session | null {
  const loc = parse_model_uri(model.uri);
  if (!loc) return null;
  const language = model.getLanguageId();
  const server = useLsp.getState().servers?.find((s) => s.languages.includes(language));
  const s = server && useLsp.getState().sessions.get(session_key(loc.repoId, server.id));
  return s && s.status === 'running' ? s : null;
}

function parse_model_uri(uri: monaco.Uri): { repoId: string; path: string } | null {
  if (uri.scheme !== 'file') return null;
  const m = /^\/([^/]+)\/(.+)$/.exec(uri.path);
  return m ? { repoId: m[1], path: m[2] } : null;
}

const timers = new WeakMap<monaco.editor.ITextModel, number>();
/** The debounced didChange of a model, if one is waiting. */
const pendingChange = new WeakMap<monaco.editor.ITextModel, () => Promise<void>>();

/** Send a model's waiting didChange now, so a query reads the text the user sees. */
async function flush_change(model: monaco.editor.ITextModel): Promise<void> {
  const change = pendingChange.get(model);
  if (!change) return;
  window.clearTimeout(timers.get(model));
  await change();
}

/** Tell the session about a model (an open editor or a definition preview) and follow its edits. */
function follow_model(model: monaco.editor.ITextModel) {
  const s = session_for(model);
  if (!s) return;
  const docs = opened.get(s.id);
  const uri = model.uri.toString();
  if (!docs || docs.has(uri)) return;
  docs.set(uri, model.getVersionId());
  void send(s.id, {
    method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: model.getLanguageId(), version: model.getVersionId(), text: model.getValue() } },
  }).catch(() => {});
  const change = async () => {
    pendingChange.delete(model);
    if (model.isDisposed() || !docs.has(uri)) return;
    docs.set(uri, model.getVersionId());
    await send(s.id, {
      method: 'textDocument/didChange',
      params: { textDocument: { uri, version: model.getVersionId() }, contentChanges: [{ text: model.getValue() }] },
    }).catch(() => {});
  };
  model.onDidChangeContent(() => {
    window.clearTimeout(timers.get(model));
    pendingChange.set(model, change);
    timers.set(model, window.setTimeout(() => void change(), CHANGE_MS));
  });
  model.onWillDispose(() => {
    if (!docs.delete(uri)) return;
    void send(s.id, { method: 'textDocument/didClose', params: { textDocument: { uri } } }).catch(() => {});
  });
}

interface Range {
  start: { line: number; character: number };
  end: { line: number; character: number };
}
interface Location {
  uri: string;
  range: Range;
}
interface Diagnostic {
  range: Range;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

const to_range = (r: Range) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
const to_position = (p: monaco.Position) => ({ line: p.lineNumber - 1, character: p.column - 1 });
const SEVERITY = [
  monaco.MarkerSeverity.Error,
  monaco.MarkerSeverity.Error,
  monaco.MarkerSeverity.Warning,
  monaco.MarkerSeverity.Info,
  monaco.MarkerSeverity.Hint,
];

/** Locations inside the open repository only (a server may point into installed packages Spectra cannot show). */
function to_locations(result: unknown, repoId: string): monaco.languages.Location[] {
  const list = (Array.isArray(result) ? result : result ? [result] : []) as (Location & { targetUri?: string; targetRange?: Range })[];
  return list
    .map((l) => ({ uri: l.uri ?? l.targetUri ?? '', range: l.range ?? l.targetRange }))
    .filter((l): l is Location => !!l.range && parse_model_uri(monaco.Uri.parse(l.uri))?.repoId === repoId)
    .map((l) => ({ uri: monaco.Uri.parse(l.uri), range: to_range(l.range) }));
}

function clear_markers(session: number) {
  for (const uri of opened.get(session)?.keys() ?? []) {
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (model) monaco.editor.setModelMarkers(model, 'language-server', []);
  }
}

function on_message(
  session: number,
  message: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string } },
) {
  if (message.id !== undefined && !message.method) {
    const slot = `${session}:${message.id}`;
    const p = pending.get(slot);
    pending.delete(slot);
    if (message.error) p?.reject(Error(message.error.message));
    else p?.resolve(message.result);
    return;
  }
  if (message.method === 'textDocument/publishDiagnostics') {
    const { uri, diagnostics } = message.params as { uri: string; diagnostics: Diagnostic[] };
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (!model || !opened.get(session)?.has(uri)) return;
    monaco.editor.setModelMarkers(
      model,
      'language-server',
      diagnostics.slice(0, 500).map((d) => ({
        ...to_range(d.range),
        severity: SEVERITY[d.severity ?? 1] ?? monaco.MarkerSeverity.Info,
        message: d.message,
        source: d.source,
        code: d.code === undefined ? undefined : String(d.code),
      })),
    );
  }
}

let listening: Promise<void> | null = null;
function listen(): Promise<void> {
  listening ??= (async () => {
    const { listen: on } = await import('@tauri-apps/api/event');
    await on<{ session: number; message: Parameters<typeof on_message>[1] }>('lsp-message', (e) =>
      on_message(e.payload.session, e.payload.message),
    );
    await on<number>('lsp-exit', (e) => {
      const state = useLsp.getState();
      for (const [k, s] of state.sessions) {
        if (s.id !== e.payload) continue;
        clear_markers(s.id);
        opened.delete(s.id);
        const sessions = new Map(state.sessions);
        sessions.set(k, { ...s, status: s.status === 'starting' ? 'failed' : 'stopped' });
        useLsp.setState({ sessions });
      }
      for (const [slot, p] of pending)
        if (slot.startsWith(`${e.payload}:`)) {
          pending.delete(slot);
          p.reject(Error('Language server stopped'));
        }
    });
    register_providers();
    monaco.editor.onDidCreateModel(follow_model);
  })();
  return listening;
}

function register_providers() {
  const languages = ['python', 'rust', 'go', 'c', 'cpp'];
  for (const language of languages) {
    monaco.languages.registerHoverProvider(language, {
      async provideHover(model, at) {
        const s = session_for(model);
        if (!s) return null;
        await flush_change(model);
        const r = await request<{ contents: unknown; range?: Range } | null>(s.id, 'textDocument/hover', {
          textDocument: { uri: model.uri.toString() },
          position: to_position(at),
        }).catch(() => null);
        if (!r) return null;
        const parts = (Array.isArray(r.contents) ? r.contents : [r.contents]).map((c) =>
          typeof c === 'string'
            ? c
            : (c as { value?: string; language?: string }).language
              ? '```' + (c as { language: string }).language + '\n' + (c as { value: string }).value + '\n```'
              : ((c as { value?: string }).value ?? ''),
        );
        // Server text is shown as markdown without HTML or command links.
        return {
          contents: parts.filter(Boolean).map((value) => ({ value, isTrusted: false, supportHtml: false })),
          range: r.range ? to_range(r.range) : undefined,
        };
      },
    });
    monaco.languages.registerDefinitionProvider(language, {
      async provideDefinition(model, at) {
        const s = session_for(model);
        if (!s) return null;
        await flush_change(model);
        const r = await request(s.id, 'textDocument/definition', {
          textDocument: { uri: model.uri.toString() },
          position: to_position(at),
        }).catch(() => null);
        return to_locations(r, s.repoId);
      },
    });
    monaco.languages.registerReferenceProvider(language, {
      async provideReferences(model, at) {
        const s = session_for(model);
        if (!s) return null;
        await flush_change(model);
        const r = await request(s.id, 'textDocument/references', {
          textDocument: { uri: model.uri.toString() },
          position: to_position(at),
          context: { includeDeclaration: true },
        }).catch(() => null);
        return to_locations(r, s.repoId);
      },
    });
  }
}
