import { useCallback, useEffect, useMemo, useState } from 'react';
import { AGENT_NAME } from '../agents/conversation';
import { participant } from '../agents/participants';
import { relay } from '../agents/relay';
import { bridge, type HistoryRecord, type RelayLogEntry } from '../bridge';
import { useAgents } from '../state/agents';
import { parse_session_key } from '../state/globalSearch';
import { sender, to_records, useHistory } from '../state/history';
import { past_decisions, file_histories, handoffs, last_match, past_conversations } from '../state/past';
import { to_entry, useRelayLog } from '../state/relayLog';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { day_label } from '../state/timeline';
import { usePageTitle } from '../state/views';
import { HistoryControls } from './HistoryControls';
import { Replay } from './Replay';
import { open_from_event } from './ContextMenu';
import { event_menu, file_change_menu } from './menus';
import { SHOWN, TimelineList, useTimelineRead } from './Timeline';

const format_when = (at: number) =>
  `${day_label(at)}, ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function usePlaces() {
  const model = useSpectra((s) => s.model);
  const known = useCallback((path: string) => !!model?.byPath.has(path), [model]);
  /** A file the reader picked: Explorer shows it. */
  const show = useCallback(
    (path: string) => {
      const i = model?.byPath.get(path);
      if (i === undefined) return;
      useShell.getState().go('explorer');
      useSpectra.getState().select(i);
      useSpectra.getState().focus_node(i);
    },
    [model],
  );
  /** A file playback reached: the map points at it and the page stays. */
  const follow = useCallback(
    (path: string) => {
      const i = model?.byPath.get(path);
      if (i !== undefined) useSpectra.getState().focus_node(i, { record: false, quiet: true });
    },
    [model],
  );
  return { known, show, follow };
}

function useRecorded(repoId: string | null) {
  const read = useCallback(() => (repoId ? bridge.timeline(repoId) : Promise.resolve(null)), [repoId]);
  return useTimelineRead(bridge.canRunAgents, read);
}

const DesktopOnly = () => (
  <p className="muted">This needs the Spectra desktop app; this browser bridge has no native runtime.</p>
);

/** What was said, by session. Read only: there is nothing to type into here. */
export function PastConversationsPage() {
  const repoId = useSpectra((s) => s.repoId);
  const title = usePageTitle('Past Conversations');
  const version = useAgents((s) => s.version);
  const saved = useHistory((s) => s.saved.get(repoId ?? ''));
  const error = useHistory((s) => s.error);
  const places = usePlaces();
  const [query, set_query] = useState('');
  const [open, set_open] = useState<string | null>(null);
  const [replaying, set_replaying] = useState(false);
  useEffect(() => {
    // Its failure is shown from the store.
    if (repoId)
      void useHistory
        .getState()
        .load(repoId)
        .catch(() => {});
  }, [repoId]);
  const all = useMemo(
    () =>
      repoId
        ? past_conversations(
            repoId,
            saved,
            [...useAgents.getState().conversations].map(([k, c]) => [k, to_records(c.entries)]),
          )
        : [],
    // version: conversations are updated in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repoId, saved, version],
  );
  if (!repoId) return null;
  const rows = all.flatMap((c) => {
    const who = parse_session_key(c.key, repoId);
    const line = last_match(c.records, query);
    return who && line ? [{ ...c, ...who, line }] : [];
  });
  const shown = open ? all.find((c) => c.key === open) : undefined;
  const who = shown && parse_session_key(shown.key, repoId);
  if (shown && who) {
    const name = participant(who.agent, who.slot);
    return (
      <section className="page" aria-label={`Conversation ${name}`}>
        <header className="page__head">
          <div className="past__bar">
            <button className="btn btn--ghost" onClick={() => (set_open(null), set_replaying(false))}>
              ‹ All conversations
            </button>
            <button className="btn" onClick={() => useAgents.getState().open_session(who.agent, who.slot)}>
              Open in Agents
            </button>
            {shown.records.length > 1 && (
              <button className="btn" aria-pressed={replaying} onClick={() => set_replaying(!replaying)}>
                Replay
              </button>
            )}
          </div>
          <h1 className="page__title">
            {name} · {AGENT_NAME[who.agent]}
          </h1>
          <p className="page__lead">Read only. To write to this session, open it in Agents.</p>
        </header>
        {replaying ? (
          <Replay
            key={shown.key}
            records={shown.records}
            title={name}
            known={places.known}
            show={places.show}
            follow={places.follow}
            on_close={() => set_replaying(false)}
          />
        ) : (
          <TranscriptLines records={shown.records} earlier={shown.earlier} known={places.known} show={places.show} />
        )}
      </section>
    );
  }
  return (
    <section className="page" aria-label="Past conversations">
      <header className="page__head">
        <h1 className="page__title">{title}</h1>
        <p className="page__lead">What you and each agent session said and did here, kept on this device.</p>
      </header>
      {!bridge.canRunAgents ? (
        <DesktopOnly />
      ) : (
        <>
          <input
            className="tl-input past__search"
            type="search"
            placeholder="Search conversations…"
            aria-label="Search conversations"
            value={query}
            onChange={(e) => set_query(e.target.value)}
          />
          {error && <p className="tone-error">{error}</p>}
          {!all.length && !error && <p className="muted">No conversation is recorded for this repository yet.</p>}
          {all.length > 0 && !rows.length && <p className="muted">No conversation has “{query}”.</p>}
          <ul className="past__list">
            {rows.map((c) => (
              <li key={c.key}>
                <button className="past__row" onClick={() => set_open(c.key)}>
                  <span className="past__name">
                    <span className={`agent-dot agent-dot--${c.agent}`} aria-hidden="true" />{' '}
                    {participant(c.agent, c.slot)} · {AGENT_NAME[c.agent]}
                  </span>
                  <span className="past__when">
                    {format_when(c.records.at(-1)!.at)} · {plural(c.records.length, 'line')}
                  </span>
                  <span className="past__text">
                    {sender(c.line)}: {c.line.text}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {bridge.canSaveHistory && <HistoryControls repoId={repoId} />}
        </>
      )}
    </section>
  );
}

function TranscriptLines({
  records,
  earlier,
  known,
  show,
}: {
  records: readonly HistoryRecord[];
  earlier: number;
  known: (path: string) => boolean;
  show: (path: string) => void;
}) {
  let last = '';
  return (
    <ol className="past__lines">
      {records.map((e, i) => {
        const d = day_label(e.at);
        const head = d !== last || i === earlier;
        last = d;
        return (
          <li key={i}>
            {head && (
              <h2 className="tl-day">
                {d}
                {i === earlier ? ' · since Spectra started' : ''}
              </h2>
            )}
            <div className={`entry past__line entry--${e.kind} entry--${e.speaker}${e.ok === false ? ' is-bad' : ''}`}>
              <span className="entry__who">{sender(e)}</span>
              {e.path && known(e.path) ? (
                <button className="entry__text entry__link" onClick={() => show(e.path!)} title="Show in Explorer">
                  {e.text}
                </button>
              ) : (
                <span className="entry__text">{e.text}</span>
              )}
              <time className="entry__when">
                {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </time>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The timeline, file by file. */
export function FileHistoryPage() {
  const repoId = useSpectra((s) => s.repoId);
  const title = usePageTitle('File History');
  const { read, error } = useRecorded(repoId);
  const places = usePlaces();
  const [query, set_query] = useState('');
  const files = useMemo(() => file_histories(read?.entries ?? []), [read]);
  if (!repoId) return null;
  const q = query.trim().toLowerCase();
  const rows = files.filter((f) => [f.path, ...f.actors].some((t) => t.toLowerCase().includes(q)));
  return (
    <section className="page" aria-label="File history">
      <header className="page__head">
        <h1 className="page__title">{title}</h1>
        <p className="page__lead">
          Files that agents said they changed, and files you saved here. Changes made by other programs, or by commands
          agents ran, are not recorded.
        </p>
      </header>
      {!bridge.canRunAgents ? (
        <DesktopOnly />
      ) : (
        <>
          <input
            className="tl-input past__search"
            type="search"
            placeholder="Search paths and names…"
            aria-label="Search files"
            value={query}
            onChange={(e) => set_query(e.target.value)}
          />
          {(error || read?.error) && (
            <p className="tone-error">The timeline could not be read: {error || read?.error}</p>
          )}
          {read?.truncated && <p className="muted">From the latest 5,000 timeline entries.</p>}
          {read && !read.error && !files.length && <p className="muted">No file change is recorded yet.</p>}
          {files.length > 0 && !rows.length && <p className="muted">No recorded file matches.</p>}
          <ul className="past__list">
            {rows.slice(0, SHOWN).map((f) => (
              <li key={f.path}>
                <FileRow file={f} {...places} />
              </li>
            ))}
          </ul>
          {rows.length > SHOWN && (
            <p className="muted">
              Showing {SHOWN} of {rows.length} files. Search to see others.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function FileRow({
  file: f,
  known,
  show,
}: {
  file: ReturnType<typeof file_histories>[number];
  known: (path: string) => boolean;
  show: (path: string) => void;
}) {
  const [open, set_open] = useState(false);
  const here = known(f.path);
  return (
    <>
      <button
        className="past__row"
        aria-expanded={open}
        onClick={() => set_open(!open)}
        data-ctx
        onContextMenu={(e) => open_from_event(e, f.path, file_change_menu(f.path))}
      >
        <span className="past__name mono">{f.path}</span>
        <span className="past__when">{format_when(f.entries[0].atMs)}</span>
        <span className="past__text">
          {f.entries[0].outcome} by {f.entries[0].actor} · {plural(f.entries.length, 'entry', 'entries')}
          {f.actors.length > 1 && ` · ${f.actors.join(', ')}`}
          {!here && ' · not on the map now'}
        </span>
      </button>
      {open && (
        <div className="past__detail">
          {here && (
            <button className="btn" onClick={() => show(f.path)}>
              Open in Explorer
            </button>
          )}
          <TimelineList entries={f.entries} can_open={() => false} on_open={show} openTitle="" menu={event_menu} />
        </div>
      )}
    </>
  );
}

/** Who allowed or refused what: handoffs between agents, then everything Guardian asked or refused. */
export function DecisionsPage() {
  const repoId = useSpectra((s) => s.repoId);
  const title = usePageTitle('Decisions');
  const { read, error } = useRecorded(repoId);
  const places = usePlaces();
  useAgents((s) => s.version); // Relay records change in place and bump this.
  const log = useRelayLog();
  const { load } = log;
  useEffect(() => void load(repoId), [repoId, load]);
  const answers = useMemo(() => past_decisions(read?.entries ?? []), [read]);
  if (!repoId) return null;
  const between = handoffs(
    relay.records.filter((a) => a.repo === repoId).flatMap((a) => to_entry(a) ?? []),
    log.saved,
  );
  return (
    <section className="page" aria-label="Decisions">
      <header className="page__head">
        <h1 className="page__title">{title}</h1>
        <p className="page__lead">
          What was approved, denied or refused here. Guardian’s sealed record is in Guardian, under Audit.
        </p>
      </header>
      {!bridge.canRunAgents ? (
        <DesktopOnly />
      ) : (
        <>
          <h2 className="tray__h">Handoffs between agents</h2>
          <p className="muted">The text that was handed over is not saved, so nothing here can be sent again.</p>
          {log.error && <p role="alert">{log.error}</p>}
          {!between.length && !log.error && <p className="muted">No handoff was decided yet.</p>}
          <ul className="past__list">
            {between.map((e) => (
              <li key={e.id} className="past__row">
                <Handoff entry={e} />
              </li>
            ))}
          </ul>
          {(log.saved.length > 0 || log.unreadable || log.written) && (
            <button className="btn btn--ghost" onClick={() => void log.clear()}>
              Delete saved handoffs…
            </button>
          )}
          <h2 className="tray__h past__next">Approvals and refusals</h2>
          {(error || read?.error) && (
            <p className="tone-error">The timeline could not be read: {error || read?.error}</p>
          )}
          {read?.truncated && <p className="muted">From the latest 5,000 timeline entries.</p>}
          {read && !read.error && !answers.length && <p className="muted">Nothing was approved or refused yet.</p>}
          <TimelineList entries={answers} can_open={places.known} on_open={places.show} openTitle="Show in Explorer" menu={event_menu} />
          {answers.length > SHOWN && (
            <p className="muted">
              Showing the latest {SHOWN} of {answers.length}. The Timeline can filter all of them.
            </p>
          )}
        </>
      )}
    </section>
  );
}

const Handoff = ({ entry: e }: { entry: RelayLogEntry }) => (
  <>
    <span className="past__name">
      {participant(e.from, e.slot)} to {participant(e.target, e.destination)} · {e.status}
    </span>
    <span className="past__when">{format_when(e.decided ?? e.at)}</span>
    <span className="past__text">
      {e.purpose} · {e.reason}
      {e.failure && ` · ${e.failure}`}
    </span>
  </>
);
