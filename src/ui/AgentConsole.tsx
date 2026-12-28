import { HistoryControls } from './HistoryControls';
import { handover_items, open_excerpt_review, open_isolated_task } from './menus';
import { ForwardForm, MissionControl } from './Relay';
import { session_address, participant, matches_participant } from '../agents/participants';
import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge, type AgentKind } from '../bridge';
import { AGENT_NAME, MAX_ENTRIES, can_relay } from '../agents/conversation';
import { useAgents } from '../state/agents';
import { can_isolate, MAX_EXCERPT } from '../state/asks';
import { useSpectra } from '../state/store';
import { DockPicker } from './DockPicker';
import { RaiseLimit } from './RaiseLimit';
import { next_limit, retains_answer, useGuardian } from '../state/guardian';
import { GroupConversation } from './GroupConversation';
import { sender, to_records, useHistory } from '../state/history';
import { Replay } from './Replay';
import type { HistoryRecord } from '../bridge';
import { views_shown } from '../state/shell';
import { shown_path } from './shownPath';

const AGENTS: AgentKind[] = ['claude-code', 'codex'];
const NONE: HistoryRecord[] = [];

/**
 * Unified agent communication: one transcript per session, a composer that
 * addresses Claude Code or Codex, and the integration status of each. Runs
 * use the agents' own CLIs and permission settings; Spectra adds edit access
 * only to a run the user ticked it for.
 */
/**
 * `docked`: shown in a dock at the view's edge rather than floating over it.
 * `dockable`: offer the position picker (not in Communication, where the console fills the view).
 */
/** Say what a refusal means for the prompt, and where the way forward is. */
function explain(why: string): string {
  if (why === 'Cancelled') return 'Not sent: the request was denied or closed in Guardian.';
  if (next_limit(why)) {
    const n = Number(/\d+/.exec(why)?.[0]);
    return `Not sent: ${n} agent${n === 1 ? ' is' : 's are'} already running, which is the limit.`;
  }
  if (why.startsWith('Offline mode requires'))
    return `Not sent: ${why}. This CLI is installed elsewhere; Agent Guardian above has monitored mode.`;
  // Guardian's journal no longer verifies: it refuses every run rather than work without its record.
  if (/^(Audit|Broken audit|Incomplete audit|Invalid audit|Incomplete archive)/.test(why))
    return `Not sent: ${why}. Guardian's audit journal failed its check, so no agent can start. Spectra does not repair it; keep its files (guardian-v1.log and those beside it) for inspection.`;
  return why;
}

/** A message here goes to the agent's own CLI, which works in the repository. These two do not. */
function SaferWays() {
  const path = useSpectra((s) => s.source?.path ?? (s.selected === null ? undefined : s.model?.nodes[s.selected]?.path));
  const off = !bridge.canRunAgents;
  return (
    <details className="how console__safer">
      <summary>Ask without giving access to this repository</summary>
      <p>
        <button
          type="button"
          className="btn"
          disabled={off || !can_isolate(path)}
          onClick={() => can_isolate(path) && open_isolated_task(path)}
        >
          Isolated task…
        </button>{' '}
        {can_isolate(path) ? <code>{path}</code> : 'Open a Python file with its tests first.'} The agent works on a copy
        in a container and returns a draft. Needs setting up.
      </p>
      <p>
        <button type="button" className="btn" disabled={off} onClick={() => open_excerpt_review()}>
          Cloud review…
        </button>{' '}
        You paste up to {MAX_EXCERPT} characters and get an opinion. Nothing runs. Needs your own API key.
      </p>
      <p className="muted">
        {off ? 'Both need the desktop app.' : 'Both are paid, need monitored mode off, and Guardian asks before anything is sent.'}
      </p>
    </details>
  );
}

export function AgentConsole({
  docked = false,
  dockable = false,
  hidden = false,
}: {
  docked?: boolean;
  dockable?: boolean;
  /** Kept mounted, with what was typed, but not shown (Replay). */
  hidden?: boolean;
}) {
  const open = useAgents((s) => s.consoleOpen);
  const set_open = useAgents((s) => s.set_console);
  const agent = useAgents((s) => s.agent);
  const set_agent = useAgents((s) => s.set_agent);
  const slot = useAgents((s) => s.slot);
  const select_session = useAgents((s) => s.select_session);
  const drafts = useAgents((s) => s.drafts);
  const unread = useAgents((s) => s.unread);
  const [filter, set_filter] = useState('');
  const [pinned, pin] = useState<string | null>(null);
  const [expanded, expand] = useState(false);
  const set_draft = useAgents((s) => s.set_draft);
  const send = useAgents((s) => s.send);
  const stop = useAgents((s) => s.stop);
  const new_conversation = useAgents((s) => s.new_conversation);
  const availability = useAgents((s) => s.availability);
  const refresh = useAgents((s) => s.refresh_availability);
  useAgents((s) => s.version); // re-render on transcript changes
  const repoId = useSpectra((s) => s.repoId);
  const guardian = useGuardian((s) => (s.repo === repoId ? s.snapshot : null));
  const model = useSpectra((s) => s.model);
  const focus_node = useSpectra((s) => s.focus_node);
  const select = useSpectra((s) => s.select);
  const saved = useHistory((s) => s.saved.get(repoId ?? ''));
  const [cont, set_cont] = useState(true);
  /** The next message's run may edit files: chosen for each run, so it is cleared once sent. */
  const [edits, set_edits] = useState(false);
  // The conversation being replayed, if any (replay closes when another one is selected).
  const [replaying, set_replaying] = useState<string | null>(null);
  // Writing to a group of agents instead of one session.
  const group = useAgents((s) => s.group);
  const set_group = useAgents((s) => s.set_group);
  const [error, set_error] = useState<string | null>(null);
  /** A launch refused at the limit on agents running at once, and the session it was for. */
  const [refused, set_refused] = useState<{ key: string; why: string } | null>(null);
  const [busy, set_busy] = useState(false);
  /** The newest `submit`, for a send that waited for an approval. */
  const latest = useRef<() => void>(() => {});
  const list = useRef<HTMLOListElement>(null);
  /** Whether the log follows new entries: true until the reader scrolls up, and again once back at the end. */
  const following = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open && availability === null) void refresh();
  }, [open, availability, refresh]);

  // Focus the composer with the caret after any prefilled text (e.g. from "Ask Claude Code").
  const prefill = useAgents((s) => s.draftSeq);
  useEffect(() => {
    const el = input.current;
    if (!open || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [open, prefill]);

  const key = session_address(repoId ?? '', agent, slot);
  const draft = drafts.get(key) ?? '';
  const store = useAgents.getState();
  const conversation = repoId ? store.conversation(key) : null;
  const people = AGENTS.flatMap((a) => {
    const ids = [...store.conversations.keys(), ...(saved?.keys() ?? [])].filter((k) =>
      k.startsWith(session_address(repoId ?? '', a, 1).slice(0, -2)),
    );
    const last = Math.max(1, ...ids.map((k) => Number(k.split('-').pop())));
    return Array.from({ length: last }, (_, i) => {
      const id = participant(a, i + 1);
      const k = session_address(repoId ?? '', a, i + 1);
      const c = store.conversations.get(k);
      const status = c?.running().length ? 'active' : ([...(c?.runs.values() ?? [])].at(-1)?.status ?? 'idle');
      return {
        id,
        k,
        agent: a,
        slot: i + 1,
        status,
        assignment: c?.entries.find((e) => e.kind === 'prompt')?.text.slice(0, 70),
      };
    });
  });
  const beside = pinned && pinned !== key && pinned.startsWith(repoId + '/') ? store.conversations.get(pinned) : null;
  const entries = conversation?.entries ?? [];
  const earlier = saved?.get(key) ?? NONE;
  const running = conversation?.running() ?? [];
  const status = useMemo(() => new Map(availability?.map((a) => [a.agent, a]) ?? []), [availability]);
  const current = status.get(agent);

  // Keyed on the newest entry, not the count: past the log's limit the count stays the same.
  const newest = entries.length ? entries[entries.length - 1].id : 0;
  // Read before this render reaches the page: was the reader at the end? (Layout changes above the
  // log, such as a Guardian banner, move the end without any scroll event.)
  const el = list.current;
  const wasAtEnd = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  useEffect(() => {
    if (following.current || wasAtEnd) list.current?.scrollTo({ top: list.current.scrollHeight });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wasAtEnd is read at render on purpose
  }, [newest, earlier.length, open, replaying]);
  // Scrolling has no effect while hidden: catch up when shown again.
  useEffect(() => {
    if (!hidden && following.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [hidden]);
  useEffect(() => {
    following.current = true;
  }, [key]);

  if (!open) return null;

  const submit = async () => {
    if (!draft.trim() || busy || running.length) return;
    set_busy(true);
    set_error(null);
    set_refused(null);
    try {
      await send(agent, draft, cont, edits);
      set_edits(false);
    } catch (e) {
      const why = String((e as Error).message ?? e);
      set_error(explain(why));
      if (next_limit(why)) set_refused({ key, why });
    } finally {
      set_busy(false);
    }
  };

  latest.current = () => void submit();
  /** After the limit was raised: send only what the button was pressed for. */
  const send_raised = () => {
    const now = useAgents.getState();
    if (now.key() === key && now.drafts.get(key) === draft) return latest.current();
    set_refused(null);
    set_error('The limit is raised. Not sent: the session or the text changed while Guardian was asking.');
  };

  // Replay playback moves the camera without filling Back/Forward with every step.
  const follow = (path: string) => {
    const i = model?.byPath.get(path);
    // The new layout keeps the conversation beside the map: moving the map must not leave it.
    if (i !== undefined) focus_node(i, { record: false, quiet: views_shown() });
  };
  const show = (path: string) => {
    const i = model?.byPath.get(path);
    if (i === undefined) return;
    select(i);
    focus_node(i);
  };

  return (
    <section
      className={`console${docked ? ' console--docked' : ''}`}
      style={
        hidden
          ? { display: 'none' }
          : expanded && !docked
            ? { width: 'calc(100% - 24px)', maxHeight: 'calc(100% - 24px)' }
            : undefined
      }
      aria-label="Agent console"
    >
      <header className="console__head">
        <h2 className="panel__title panel__title--small">Agents</h2>
        <div className="segmented" role="radiogroup" aria-label="Address">
          {AGENTS.map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={!group && agent === a}
              className={`segmented__btn agent-pick agent-pick--${a}${!group && agent === a ? ' is-on' : ''}`}
              onClick={() => {
                set_group(false);
                set_agent(a);
              }}
            >
              <span className="agent-dot" aria-hidden="true" /> {AGENT_NAME[a]}
            </button>
          ))}
          <button
            role="radio"
            aria-checked={group}
            className={`segmented__btn${group ? ' is-on' : ''}`}
            onClick={() => set_group(true)}
            title="Write to several agents at once"
          >
            Group
          </button>
        </div>
        <span className="spacer" />
        <button
          className="btn btn--ghost"
          onClick={() => void new_conversation(agent)}
          disabled={group || !bridge.canRunAgents || !repoId || !!running.length || busy}
        >
          New conversation
        </button>
        <button className="icon-btn" onClick={() => set_open(false)} aria-label="Close agent console">
          ×
        </button>
      </header>

      {!group && (
        <div className="console__head">
          <strong>To {participant(agent, slot)}</strong>
          {earlier.length + entries.length > 1 && (
            <button
              className="btn btn--ghost"
              aria-pressed={replaying === key}
              onClick={() => set_replaying(replaying === key ? null : key)}
              title="Step through what this conversation recorded"
            >
              Replay
            </button>
          )}
          <button
            className="btn"
            disabled={!repoId || people.filter((p) => p.agent === agent).length >= 999}
            onClick={() => select_session(agent, people.filter((p) => p.agent === agent).length + 1)}
          >
            + Session
          </button>
          <button className="btn" aria-pressed={key === pinned} onClick={() => pin(pinned === key ? null : key)}>
            {key === pinned ? 'Unpin' : 'Pin transcript'}
          </button>
          {!docked && (
            <button className="btn" onClick={() => expand(!expanded)}>
              {expanded ? 'Compact' : 'Expand'}
            </button>
          )}
          {dockable && <DockPicker panel="consoleDock" label="Agent console" />}
        </div>
      )}
      <details className="console__integrations" style={{ overflow: 'auto', maxHeight: 180 }}>
        <summary>
          Local participants · {model?.scene.repo.name} · {model?.scene.repo.branch} · {unread.size} unread across
          workspaces
        </summary>
        <input
          aria-label="Filter participants"
          placeholder="AI, human, provider, ID, active…"
          value={filter}
          onChange={(e) => set_filter(e.target.value)}
        />
        <div>{model && shown_path(model.scene.repo.root)}</div>
        {'human local developer'.includes(filter.toLowerCase()) && <div>Human · Local developer</div>}
        {people
          .filter((p) => matches_participant(filter, `AI ${p.id} ${AGENT_NAME[p.agent]}`, p.status, p.assignment))
          .map((p) => (
            <button key={p.k} className="btn" aria-pressed={!group && key === p.k} onClick={() => (set_group(false), select_session(p.agent, p.slot))}>
              {p.id} · AI · {AGENT_NAME[p.agent]} · {p.status} {unread.has(p.k) ? ' · unread' : ''} {p.assignment}
            </button>
          ))}
      </details>
      <details className="console__integrations">
        <summary>
          Integrations ·{' '}
          {AGENTS.map((a) => (
            <span key={a} className="muted">
              {AGENT_NAME[a]}:{' '}
              {!bridge.canRunAgents
                ? 'desktop only'
                : availability === null
                  ? '…'
                  : status.get(a)?.found
                    ? status.get(a)?.version || 'installed'
                    : 'not found'}
              {a === 'claude-code' ? ' · ' : ''}
            </span>
          ))}
        </summary>
        <ul className="console__facts">
          <li>
            <b>Claude Code</b> runs as <code>claude -p --output-format stream-json</code>; <b>Codex</b> as{' '}
            <code>codex exec --experimental-json</code>, in the open repository.
          </li>
          <li>
            Each agent uses its own sign-in and your own permission, approval and sandbox settings. It can’t ask you
            during a run, so with default settings its edits are refused. Tick “May edit files” to allow them for one
            run. Commands, such as tests, need an allow rule in the agent’s own settings.
          </li>
          <li>
            Spectra shows what the agent reports doing (messages, tools, files, commands). It does not show model
            reasoning.
          </li>
          <li>
            Sessions started outside Spectra appear once you install the observation hooks, under Agent Connections.
          </li>
        </ul>
        {bridge.canRunAgents && (
          <button className="btn btn--ghost" onClick={() => void refresh()}>
            Check again
          </button>
        )}
      </details>

      {bridge.canSaveHistory && repoId && <HistoryControls repoId={repoId} on_error={set_error} />}
      {repoId && bridge.canRunAgents && <MissionControl key={repoId} repo={repoId} show={show} />}
      {group && repoId ? (
        <GroupConversation
          repo={repoId}
          on_open={(a, n) => {
            set_group(false);
            select_session(a, n);
          }}
        />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, minHeight: 80, overflow: 'hidden', flex: '1 1 auto' }}>
            {beside && pinned && (
              <aside style={{ width: '45%', overflow: 'auto' }}>
                <button className="btn" onClick={() => pin(null)}>
                  Unpin {pinned.split('/').pop()}
                </button>
                {beside.entries.map((e) => (
                  <p key={e.id} className="entry__text">
                    {sender(e)} · {e.text}
                  </p>
                ))}
              </aside>
            )}
            {replaying === key ? (
              <Replay
                key={key}
                records={[...earlier, ...to_records(entries)]}
                title={participant(agent, slot)}
                known={(p) => !!model?.byPath.has(p)}
                show={show}
                follow={follow}
                on_close={() => set_replaying(null)}
              />
            ) : (
              <ol
                className="console__log"
                ref={list}
                aria-live="polite"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
                }}
              >
                {!!conversation?.dropped && (
                  <li className="console__empty">
                    {conversation.dropped} earlier {conversation.dropped === 1 ? 'entry is' : 'entries are'} no longer
                    shown. This view keeps every prompt and the latest {MAX_ENTRIES} entries; the Activity Timeline
                    keeps the first 40 messages of each run.
                  </li>
                )}
                {earlier.length > 0 && (
                  <>
                    <li className="console__earlier">Earlier · saved on this device · read only</li>
                    {earlier.map((e, i) => (
                      <li
                        key={`saved-${i}`}
                        className={`entry entry--saved entry--${e.kind} entry--${e.speaker}${e.ok === false ? ' is-bad' : ''}`}
                      >
                        <span className="entry__who">{sender(e)}</span>
                        {e.path && model?.byPath.has(e.path) ? (
                          <button
                            className="entry__text entry__link"
                            onClick={() => show(e.path!)}
                            title="Show in space"
                          >
                            {e.text}
                          </button>
                        ) : (
                          <span className="entry__text">{e.text}</span>
                        )}
                        <time className="entry__when">{new Date(e.at).toLocaleString()}</time>
                      </li>
                    ))}
                    {entries.length > 0 && <li className="console__earlier">This launch</li>}
                  </>
                )}
                {entries.length === 0 && earlier.length === 0 && (
                  <li className="console__empty">
                    {bridge.canRunAgents
                      ? 'Ask Claude Code or Codex about this repository. Their activity appears here and in space.'
                      : 'Agent runs need the Spectra desktop app.'}
                  </li>
                )}
                {entries.map((e) => (
                  <li
                    key={key + e.id}
                    className={`entry entry--${e.kind} entry--${e.speaker}${e.ok === false ? ' is-bad' : ''}`}
                  >
                    <span className="entry__who">{sender(e)}</span>
                    {e.path ? (
                      <button className="entry__text entry__link" onClick={() => show(e.path!)} title="Show in space">
                        {e.text}
                      </button>
                    ) : (
                      <span className="entry__text">{e.text}</span>
                    )}
                    {e.kind === 'message' && conversation && retains_answer(guardian, e.runId) && can_relay(conversation.runs, e.runId) && (
                      <ForwardForm entry={e} on_error={set_error} />
                    )}
                    {/* A failure is where another agent is wanted. What Guardian holds is not passed on. */}
                    {e.runId !== null &&
                      !entries.some((x) => x.runId === e.runId && x.id > e.id) &&
                      handover_items(key, e.runId).map(
                        (i) =>
                          'run' in i && (
                            <button key={i.label} className="btn entry__hand" title="Writes a draft for it. Nothing is sent." onClick={i.run}>
                              {i.label}
                            </button>
                          ),
                      )}
                  </li>
                ))}
              </ol>
            )}
          </div>

          {running.map((r) => (
            <div key={r.runId} className="console__running">
              <span className={`agent-dot agent-dot--${r.agent} is-live`} aria-hidden="true" />
              {AGENT_NAME[r.agent]} is working…
              <button className="btn btn--ghost" onClick={() => void stop(r.runId)}>
                Stop
              </button>
            </div>
          ))}

          <form
            className="console__compose"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <textarea
              ref={input}
              value={draft}
              rows={3}
              maxLength={32000}
              placeholder={`Message ${participant(agent, slot)} · ${AGENT_NAME[agent]}…  (Ctrl+Enter to send)`}
              aria-label={`Message ${participant(agent, slot)} · ${AGENT_NAME[agent]}`}
              disabled={!bridge.canRunAgents || !repoId}
              onChange={(e) => set_draft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <SaferWays />
            <div className="console__actions">
              <label className="field">
                <input type="checkbox" checked={cont} onChange={(e) => set_cont(e.target.checked)} /> Continue
                conversation
              </label>
              <label
                className="field"
                title="For this run only, and shown in Guardian’s window. Without it the agent’s own settings decide, and by default they refuse every edit."
              >
                <input type="checkbox" checked={edits} onChange={(e) => set_edits(e.target.checked)} /> May edit files
              </label>
              {error && (
                <span className="console__error" role="alert">
                  {error}
                </span>
              )}
              {refused?.key === key && repoId && (
                <RaiseLimit
                  repo={repoId}
                  message={refused.why}
                  then="and send"
                  on_raised={send_raised}
                  on_error={(why) => set_error(explain(why))}
                />
              )}
              <span className="spacer" />
              <button
                className="btn btn--primary"
                type="submit"
                disabled={
                  !bridge.canRunAgents ||
                  !repoId ||
                  !draft.trim() ||
                  busy ||
                  !!running.length ||
                  (availability !== null && !current?.found)
                }
              >
                Send to {AGENT_NAME[agent]}
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
