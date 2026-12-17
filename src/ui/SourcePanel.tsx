import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { useSpectra } from '../state/store';
import { palette } from '../theme';

// Bundle Monaco locally: no CDN loading (CSP: script-src 'self').
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: (_id: string, label: string) => {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });

monaco.editor.defineTheme('spectra-obsidian', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6b7280', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'E4B67C' },
    { token: 'string', foreground: 'c9b79c' },
    { token: 'number', foreground: 'FFB54A' },
    { token: 'type', foreground: 'd6c3a5' },
  ],
  colors: {
    'editor.background': palette.surface,
    'editor.lineHighlightBackground': '#16181d',
    'editorLineNumber.foreground': '#3a3f49',
    'editorLineNumber.activeForeground': '#BA854B',
    'editor.selectionBackground': '#64401E88',
    'editorCursor.foreground': '#E4B67C',
    'scrollbarSlider.background': '#ffffff14',
  },
});

const LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', md: 'markdown', rs: 'rust', py: 'python', go: 'go', java: 'java',
  kt: 'kotlin', cs: 'csharp', cpp: 'cpp', cc: 'cpp', h: 'cpp', hpp: 'cpp', c: 'c',
  css: 'css', scss: 'scss', less: 'less', html: 'html', xml: 'xml', svg: 'xml',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', sh: 'shell', bash: 'shell',
  ps1: 'powershell', sql: 'sql', swift: 'swift', rb: 'ruby', php: 'php', dart: 'dart',
  lua: 'lua', r: 'r', graphql: 'graphql', dockerfile: 'dockerfile', vue: 'html',
};

export function languageFor(path: string): string {
  const base = path.split('/').pop()!.toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  const ext = base.includes('.') ? base.split('.').pop()! : '';
  return LANG[ext] ?? 'plaintext';
}

/**
 * Review state of the source view (read-only). Editing, diffs, tabs and
 * language-server intelligence arrive in Phase 6.
 */
export default function SourcePanel() {
  const source = useSpectra((s) => s.source);
  const setSource = useSpectra((s) => s.setSource);
  if (!source) return null;
  const f = source.file;
  return (
    <section className="source" aria-label={`Source of ${source.path}`}>
      <header className="source__head">
        <span className="mode-pill" title="Read-only review. Editing arrives with the Monaco editing milestone.">Review</span>
        <span className="mono source__path">{source.path}</span>
        {f?.truncated && <span className="badge badge--modified">truncated at 2 MB</span>}
        <button className="icon-btn" onClick={() => setSource(null)} aria-label="Close source view">
          ×
        </button>
      </header>
      <div className="source__body">
        {source.loading && <div className="source__msg">Loading…</div>}
        {source.error && <div className="source__msg source__msg--error">{source.error}</div>}
        {f && f.binary && <div className="source__msg">Binary file — not displayed.</div>}
        {f && !f.binary && (
          <Editor
            value={f.text}
            language={languageFor(f.path)}
            theme="spectra-obsidian"
            options={{
              readOnly: true,
              domReadOnly: true,
              minimap: { enabled: false },
              fontSize: 13,
              lineHeight: 20,
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              scrollBeyondLastLine: false,
              renderLineHighlight: 'line',
              smoothScrolling: true,
              folding: true,
              automaticLayout: true,
              unicodeHighlight: { ambiguousCharacters: true, invisibleCharacters: true },
            }}
          />
        )}
      </div>
    </section>
  );
}
