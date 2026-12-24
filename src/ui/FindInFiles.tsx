import { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { useDiagnostics } from '../state/diagnostics';
import { draft_key, get_draft } from '../state/drafts';
import { search_files, useFind, type SearchSummary } from '../state/search';
import { useSpectra } from '../state/store';

/** Search the text of the repository's indexed files (Ctrl+Shift+F, or the search box). `button`: with its own in the status bar. */
export function FindInFiles({ button }: { button: boolean }) {
  const open = useFind((s) => s.open);
  const set_open = useFind((s) => s.set_open);
  const repoId = useSpectra((s) => s.repoId);
  const model = useSpectra((s) => s.model);
  const [query, set_query] = useState('');
  const [caseSensitive, set_case] = useState(false);
  const [summary, set_summary] = useState<SearchSummary | null>(null);
  const [busy, set_busy] = useState(false);
  const run = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  // A new repository invalidates results and stops a running search.
  useEffect(() => {
    run.current++;
    set_summary(null);
    set_busy(false);
  }, [repoId]);

  async function search(query: string) {
    if (!repoId || !model || !query) return;
    const id = ++run.current;
    set_busy(true);
    set_summary(null);
    const paths = model.nodes.filter((n) => n.kind === 'file').map((n) => n.path);
    // Unsaved edits are searched as they are in the editor.
    const read = async (path: string) => {
      const draft = get_draft(draft_key(repoId, path));
      return draft ? { ...draft.base, text: draft.text } : bridge.read_source(repoId, path);
    };
    const done = await search_files(
      paths,
      read,
      query,
      caseSensitive,
      () => run.current !== id,
      (s) => run.current === id && set_summary({ ...s, results: [...s.results] }),
    );
    if (run.current !== id) return;
    set_summary(done);
    set_busy(false);
  }

  const asked = useFind((s) => s.asked);
  useEffect(() => {
    if (!asked) return;
    useFind.setState({ asked: null });
    set_query(asked.text);
    void search(asked.text);
    // Once for each time it is asked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  const count = summary?.results.reduce((n, r) => n + r.matches.length, 0) ?? 0;
  return (
    <>
      {button && (
        <button
          className="btn btn--ghost"
          onClick={() => set_open(!open)}
          aria-expanded={open}
          title="Search in files (Ctrl+Shift+F)"
        >
          Find
        </button>
      )}
      {open && (
        <section className="find" aria-label="Search in files">
          <header className="find__head">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void search(query);
              }}
            >
              <input
                ref={input}
                value={query}
                onChange={(e) => set_query(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && set_open(false)}
                placeholder="Search text in files"
                aria-label="Search text in files"
              />
              <label className="muted">
                <input type="checkbox" checked={caseSensitive} onChange={(e) => set_case(e.target.checked)} /> Match case
              </label>
              <button className="btn btn--primary" disabled={!query || !model}>
                Search
              </button>
              {busy && (
                <button type="button" className="btn" onClick={() => (run.current++, set_busy(false))}>
                  Stop
                </button>
              )}
            </form>
            <button className="btn btn--ghost" onClick={() => set_open(false)} aria-label="Close search">
              ×
            </button>
          </header>
          <p className="muted find__status" aria-live="polite">
            {busy
              ? `Searching… ${count} matches so far`
              : summary
                ? `${count} matches in ${summary.results.length} files · ${summary.searched} files searched` +
                  (summary.skipped ? ` · ${summary.skipped} binary, too large or unreadable skipped` : '') +
                  (summary.limited ? ' · stopped at the limit (500 matches or 5000 files)' : '')
                : 'Literal text, indexed files only (the same files as the scene). Unsaved edits are searched as shown in the editor.'}
          </p>
          <div className="find__results">
            {summary?.results.map((r) => (
              <div key={r.path} className="find__file">
                <strong className="mono">{r.path}</strong>
                {r.matches.map((m) => (
                  <button
                    key={`${m.line}:${m.column}`}
                    className="find__match"
                    onClick={() => useDiagnostics.getState().show_at(r.path, m.line, m.column)}
                  >
                    <span className="muted">{m.line}</span> {m.preview}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
