/**
 * A detached panel window (brief §34). It shares no memory with the main
 * window: it reads what it shows through the few native commands its kind is
 * granted (src-tauri/src/panels.rs) and asks the main window to show a file.
 * Read-only: it sends nothing to agents, approves nothing, changes no files.
 */
import { useCallback, useEffect, useState } from 'react';
import type { TimelineRead } from '../bridge/types';
import { merge_activity, type Activity } from '../guardian/center';
import { display_label, PANEL_NAME, type Displays, type PanelKind } from '../state/panels';
import { LiveActivity } from '../ui/securityParts';
import { TimelineView } from '../ui/Timeline';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Context {
  panel: PanelKind;
  repoId: string | null;
  repoName: string | null;
}

/** Which display this window is on, and a picker to move it. */
function DisplayPicker({ label }: { label: string }) {
  const [d, set_d] = useState<Displays | null>(null);
  const load = useCallback(() => {
    invoke<Displays>('displays_now')
      .then(set_d)
      .catch(() => set_d(null));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);
  if (!d || d.displays.length < 2) return null;
  const here = d.windows.find((w) => w.label === label)?.display ?? null;
  return (
    <label className="panel-win__display">
      Display{' '}
      <select
        value={here ?? ''}
        onChange={(e) =>
          void invoke('window_to_display', { target: label, index: Number(e.target.value) }).then(load, load)
        }
      >
        {here === null && <option value="">None</option>}
        {d.displays.map((x, i) => (
          <option key={i} value={i}>
            {display_label(x, i)}
          </option>
        ))}
      </select>
    </label>
  );
}

function SecurityFeed() {
  const [feed, set_feed] = useState<Activity[]>([]);
  const [error, set_error] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let last = 0;
    const read = () =>
      invoke<Activity[]>('guardian_activity', { after: last })
        .then((incoming) => {
          if (!live) return;
          last = incoming.at(-1)?.seq ?? last;
          set_feed((f) => merge_activity(f, incoming));
          set_error(null);
        })
        .catch((e: unknown) => live && set_error(`Guardian's activity could not be read: ${describe(e)}`));
    void read();
    const t = setInterval(() => void read(), 2000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return <LiveActivity feed={feed} error={error} />;
}

export default function Panel() {
  const [ctx, set_ctx] = useState<Context | null>(null);
  const [error, set_error] = useState<string | null>(null);
  const load = useCallback(() => {
    invoke<Context>('panel_context')
      .then((c) => (set_ctx(c), set_error(null)))
      .catch((e: unknown) => set_error(describe(e)));
  }, []);
  useEffect(() => {
    load();
    let off: (() => void) | undefined;
    let live = true;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen('panel-rebound', load).then((u) => (live ? (off = u) : u())),
    );
    return () => {
      live = false;
      off?.();
    };
  }, [load]);
  const read_timeline = useCallback(() => invoke<TimelineRead>('panel_timeline'), []);
  if (error) return <p className="tone-error panel-win__error">This window could not start: {error}</p>;
  if (!ctx) return null;
  const label = `panel-${ctx.panel}`;
  document.title = `Spectra · ${PANEL_NAME[ctx.panel]}${ctx.repoName ? ` · ${ctx.repoName}` : ''}`;
  return (
    <main className="panel-win" aria-label={PANEL_NAME[ctx.panel]}>
      <header className="panel-win__head">
        <h1 className="page__title">{PANEL_NAME[ctx.panel]}</h1>
        {ctx.repoName && ctx.panel === 'timeline' && <span className="muted">{ctx.repoName}</span>}
        <span className="panel-win__spacer" />
        <DisplayPicker label={label} />
        <button
          className="btn btn--ghost"
          onClick={() => void invoke('panel_dock')}
          title="Close this window and show the view in Spectra's main window again"
        >
          Back to the main window
        </button>
      </header>
      {ctx.panel === 'timeline' ? (
        ctx.repoId ? (
          <TimelineView
            key={ctx.repoId}
            available
            read={read_timeline}
            can_open={() => true}
            on_open={(path) => void invoke('panel_reveal', { path })}
            openTitle="Show in Spectra's main window"
          />
        ) : (
          <p className="muted">No repository is bound to this window.</p>
        )
      ) : (
        <SecurityFeed />
      )}
    </main>
  );
}
