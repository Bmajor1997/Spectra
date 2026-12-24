import { RaiseLimit } from './RaiseLimit';
import { useEffect, useRef, useState } from 'react';

import { bridge, type AgentKind } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { session_address } from '../agents/participants';
import { purposes } from '../agents/relay';
import {
  DEVELOPER,
  GROUP_MESSAGE,
  GROUP_SIZE,
  NEXT,
  ROUNDS,
  free_slots,
  group_thread,
  parse_label,
  talk_summary,
  type TalkInfo,
} from '../agents/talks';
import { useAgents } from '../state/agents';

const error_text = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'Native request failed or was cancelled';

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

const session_label = (agent: AgentKind, slot: number) => `${agent === 'codex' ? 'CX' : 'CL'}-${String(slot).padStart(2, '0')}`;
const name_of = (l: string) => {
  const p = parse_label(l);
  return p ? AGENT_NAME[p.agent] : l;
};

/** Labels of this repository's sessions that already have a transcript. */
function taken_labels(repo: string) {
  const out = new Set<string>();
  for (const [key, c] of useAgents.getState().conversations)
    if (key.startsWith(repo + '/') && c.runs.size) out.add(key.slice(repo.length + 1));
  return out;
}

interface Member {
  agent: AgentKind;
  slot: number;
  /** Turns this agent may take for the message. */
  turns: number;
}

/**
 * Group conversations (master brief §13, §17; Guardian §6): the developer
 * writes to two to four agents at once. Guardian asks once in its own window;
 * then Spectra gives the message to each agent in turn, and each reply to the
 * agents after it, for the chosen rounds. Replies shown here are read from
 * each agent's own transcript.
 */
export function GroupConversation({
  repo,
  on_open,
}: {
  repo: string;
  on_open: (agent: AgentKind, slot: number) => void;
}) {
  useAgents((s) => s.version); // re-render as replies arrive
  const availability = useAgents((s) => s.availability);
  const [talks, set_talks] = useState<TalkInfo[] | null>(null);
  const [chosen, choose] = useState<number | 'new' | null>(null);
  const [error, set_error] = useState('');
  const [busy, set_busy] = useState(false);
  const read = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!bridge.canRunAgents) return;
    let live = true;
    read.current = () =>
      void invoke<TalkInfo[]>('relay_talks', { repoId: repo })
        .then((t) => live && set_talks(t.filter((x) => x.group)))
        .catch((e) => live && set_error(error_text(e)));
    read.current();
    const timer = setInterval(read.current, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [repo]);

  if (!bridge.canRunAgents) return <p className="console__empty">Group conversations need the Spectra desktop app.</p>;
  if (talks === null) return <p className="console__empty">Loading group conversations…</p>;

  const current = chosen === 'new' ? null : (talks.find((t) => t.id === chosen) ?? talks[0] ?? null);
  const missing = (agent: AgentKind) =>
    availability !== null && !availability.some((a) => a.agent === agent && a.found);

  /** Resolves true only if `work` succeeded, so typed text is kept otherwise. */
  const act = async (work: () => Promise<unknown>): Promise<boolean> => {
    set_busy(true);
    set_error('');
    try {
      await work();
      read.current();
      return true;
    } catch (e) {
      const why = error_text(e);
      if (why !== 'Cancelled') set_error(why);
      return false;
    } finally {
      set_busy(false);
    }
  };

  return (
    <div className="group">
      <div className="group__bar">
        {talks.length > 0 && (
          <label className="field">
            Group{' '}
            <select
              value={current?.id ?? 'new'}
              onChange={(e) => choose(e.target.value === 'new' ? 'new' : Number(e.target.value))}
            >
              {talks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.members.join(', ')} · {t.state}
                </option>
              ))}
              <option value="new">New group…</option>
            </select>
          </label>
        )}
        <span className="spacer" />
        {current && (
          <button className="btn btn--ghost" onClick={() => choose('new')}>
            New group
          </button>
        )}
      </div>
      {error && (
        <p className="console__error" role="alert">
          {error} <RaiseLimit repo={repo} message={error} on_raised={() => set_error('')} on_error={set_error} />
        </p>
      )}
      {current ? (
        <ConversationThread
          repo={repo}
          talk={current}
          busy={busy}
          on_open={on_open}
          on_stop={() => void act(() => invoke('relay_talk_stop', { repoId: repo, talk: current.id }))}
          on_reply={(message, rounds) =>
            act(() => invoke('relay_group_continue', { repoId: repo, talk: current.id, rounds, message }))
          }
          on_note={(message) => act(() => invoke('relay_group_note', { repoId: repo, talk: current.id, message }))}
        />
      ) : (
        <NewGroup
          repo={repo}
          busy={busy}
          missing={missing}
          running={talks.some((t) => t.state === 'active')}
          on_send={(request) =>
            act(async () => {
              const id = await invoke<number>('relay_group_open', { repoId: repo, request });
              choose(id);
            })
          }
        />
      )}
    </div>
  );
}

function NewGroup({
  repo,
  busy,
  missing,
  running,
  on_send,
}: {
  repo: string;
  busy: boolean;
  missing: (agent: AgentKind) => boolean;
  running: boolean;
  on_send: (request: {
    members: { provider: AgentKind; slot: number }[];
    purpose: string;
    objective: string;
    rounds: number;
    budgets: number[];
    message: string;
  }) => Promise<boolean>;
}) {
  const [members, set_members] = useState<Member[]>(() =>
    free_slots(['claude-code', 'codex'], taken_labels(repo)).map((m) => ({ ...m, turns: 1 })),
  );
  const [purpose, set_purpose] = useState<string>('Coordination');
  const [objective, set_objective] = useState('');
  const [message, set_message] = useState('');
  const labels = members.map((m) => session_label(m.agent, m.slot));
  const total = members.reduce((n, m) => n + m.turns, 0);
  const duplicate = labels.some((l, i) => labels.indexOf(l) !== i);
  const absent = [...new Set(members.map((m) => m.agent))].filter(missing);
  const problem = running
    ? 'A conversation is already running in this worktree.'
    : duplicate
      ? 'Each agent session can take part once.'
      : absent.length
        ? `${absent.map((a) => AGENT_NAME[a]).join(' and ')} was not found on this computer.`
        : !objective.trim()
          ? 'Say what the group should achieve.'
          : !message.trim()
            ? 'Write your message to the group.'
            : '';
  const set = (i: number, m: Partial<Member>) => set_members((all) => all.map((x, j) => (j === i ? { ...x, ...m } : x)));
  const taken = taken_labels(repo);
  const continuing = labels.filter((l) => taken.has(l));

  return (
    <form
      className="group__new"
      aria-label="New group conversation"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || busy) return;
        void on_send({
          members: members.map((m) => ({ provider: m.agent, slot: m.slot })),
          purpose,
          objective: objective.trim(),
          rounds: members[0].turns,
          budgets: members.map((m) => m.turns),
          message: message.trim(),
        });
      }}
    >
      <p className="muted">
        Write to several agents at once. Your message goes to the first agent. Each agent can choose who speaks next by
        ending its reply with “{NEXT} CX-01”, or hand the floor back to you with “{NEXT} developer”; otherwise the order
        below continues. No agent speaks twice in a row or beyond its turns. Guardian asks once, in its own window; it
        screens every reply and holds the group if one looks dangerous. The group may only talk: anything an agent wants
        to do still needs its own approval.
      </p>
      <fieldset className="group__members">
        <legend>Agents, in turn order</legend>
        {members.map((m, i) => (
          <div key={i} className="group__member">
            <select
              aria-label={`Agent ${i + 1}`}
              value={m.agent}
              onChange={(e) => set(i, { agent: e.target.value as AgentKind })}
            >
              <option value="claude-code">Claude Code</option>
              <option value="codex">Codex</option>
            </select>
            <label>
              Session{' '}
              <input
                type="number"
                min={1}
                max={999}
                value={m.slot}
                aria-label={`Session number for agent ${i + 1}`}
                onChange={(e) => set(i, { slot: Math.min(999, Math.max(1, e.target.valueAsNumber || 1)) })}
              />
            </label>
            <span className="mono">{session_label(m.agent, m.slot)}</span>
            <label>
              Turns{' '}
              <select
                aria-label={`Turns for ${session_label(m.agent, m.slot)}`}
                value={m.turns}
                onChange={(e) => set(i, { turns: Number(e.target.value) })}
              >
                {ROUNDS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            {members.length > GROUP_SIZE.min && (
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ${session_label(m.agent, m.slot)}`}
                onClick={() => set_members((all) => all.filter((_, j) => j !== i))}
              >
                ×
              </button>
            )}
          </div>
        ))}
        {members.length < GROUP_SIZE.max && (
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() =>
              set_members((all) => {
                const agent: AgentKind =
                  all.filter((m) => m.agent === 'codex').length * 2 < all.length ? 'codex' : 'claude-code';
                const used = new Set([...taken, ...all.map((m) => session_label(m.agent, m.slot))]);
                return [...all, ...free_slots([agent], used).map((m) => ({ ...m, turns: all[0]?.turns ?? 1 }))];
              })
            }
          >
            + Add an agent
          </button>
        )}
        {continuing.length > 0 && (
          <p className="muted">
            {continuing.join(', ')} already {continuing.length === 1 ? 'has' : 'have'} a conversation: the group starts
            a new session there, and that conversation is not continued.
          </p>
        )}
      </fieldset>
      <div className="group__row">
        <label className="field">
          Purpose{' '}
          <select value={purpose} onChange={(e) => set_purpose(e.target.value)}>
            {purposes.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className="field group__objective">
          Objective{' '}
          <input
            value={objective}
            maxLength={160}
            placeholder="What should the group achieve?"
            onChange={(e) => set_objective(e.target.value.replace(/[\r\n]/g, ' '))}
          />
        </label>
        <span className="muted">
          {total} turn{total === 1 ? '' : 's'} in all
        </span>
      </div>
      <textarea
        rows={4}
        maxLength={GROUP_MESSAGE}
        value={message}
        aria-label="Message to the group"
        placeholder={`Message ${labels.join(', ')}…`}
        onChange={(e) => set_message(e.target.value)}
      />
      <div className="console__actions">
        {problem && <span className="muted">{problem}</span>}
        <span className="spacer" />
        <button className="btn btn--primary" type="submit" disabled={busy || !!problem}>
          Send to the group…
        </button>
      </div>
    </form>
  );
}

function RoundsSelect({ value, on_change, agents }: { value: number; on_change: (n: number) => void; agents: number }) {
  return (
    <label className="field">
      Turns each{' '}
      <select value={value} onChange={(e) => on_change(Number(e.target.value))}>
        {ROUNDS.map((n) => (
          <option key={n} value={n}>
            {n} ({n * agents} in all)
          </option>
        ))}
      </select>
    </label>
  );
}

function ConversationThread({
  repo,
  talk: t,
  busy,
  on_open,
  on_stop,
  on_reply,
  on_note,
}: {
  repo: string;
  talk: TalkInfo;
  busy: boolean;
  on_open: (agent: AgentKind, slot: number) => void;
  on_stop: () => void;
  on_reply: (message: string, rounds: number) => Promise<boolean>;
  on_note: (message: string) => Promise<boolean>;
}) {
  const [message, set_message] = useState('');
  const [note, set_note] = useState('');
  const [rounds, set_rounds] = useState(1);
  const list = useRef<HTMLOListElement>(null);
  const store = useAgents.getState();
  const thread = group_thread(t, (l, run) => {
    const p = parse_label(l);
    const c = p ? store.conversations.get(session_address(repo, p.agent, p.slot)) : undefined;
    return {
      texts: (c?.entries ?? [])
        .filter((e) => e.runId === run && e.kind === 'message' && e.speaker !== 'human')
        .map((e) => e.text),
      running: c?.runs.get(run)?.status === 'running',
    };
  });
  const length = thread.length;
  const lastTurn = thread.map((x) => x.kind).lastIndexOf('turn');
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [length, t.id]);

  return (
    <>
      <details className="group__summary">
        <summary>
          {t.members.join(', ')} · {t.purpose} · {t.used} of {t.turns} turns ·{' '}
          {t.state === 'active' && t.left.length > 0 && (
            <>left: {t.members.map((m, i) => `${m} ${t.left[i] ?? 0}`).join(', ')} · </>
          )}
          <span className={`group__state group__state--${t.state}`}>
            {t.state === 'active' ? 'talking' : t.state === 'held' ? 'held by Guardian' : 'ended'}
          </span>
        </summary>
        <dl className="talk__summary">
          {talk_summary(t).map(([q, a]) => (
            <div key={q}>
              <dt>{q}</dt>
              <dd>{a}</dd>
            </div>
          ))}
        </dl>
      </details>
      <ol className="console__log group__thread" ref={list} aria-live="polite" aria-label={`Group ${t.id}`}>
        {thread.map((item, i) =>
          item.kind === 'developer' ? (
            <li key={'d' + i} className="entry entry--prompt entry--human">
              <span className="entry__who">You</span>
              <span className="entry__text">{item.text}</span>
            </li>
          ) : (
            <li key={item.run} className={`entry entry--message entry--${parse_label(item.by)?.agent ?? 'human'}`}>
              <span className="entry__who" title={name_of(item.by)}>
                {item.by}
                {item.chosenBy && <span className="muted"> · chosen by {item.chosenBy}</span>}
                <button
                  className="group__open"
                  aria-label={`Open ${item.by}'s transcript`}
                  onClick={() => {
                    const p = parse_label(item.by);
                    if (p) on_open(p.agent, p.slot);
                  }}
                >
                  Transcript
                </button>
              </span>
              <span className="entry__text">
                {item.state === 'working'
                  ? 'Working…'
                  : item.state === 'silent'
                    ? 'No reply reported in this run.'
                    : item.replies.join('\n\n')}
                {t.state === 'held' && i === lastTurn && (
                  <span className="group__held"> Guardian held this reply: it was not carried to the group.</span>
                )}
                {item.findings.length > 0 && (
                  <span className="group__findings">
                    {' '}
                    Guardian noted in the message it received:{' '}
                    {item.findings.map((f) => `${f.rule} (${f.severity})`).join('; ')}.
                  </span>
                )}
              </span>
            </li>
          ),
        )}
      </ol>
      {t.state === 'held' && (
        <p role="alert">
          Guardian held a message and did not carry it:{' '}
          {t.held.map((f) => `${f.rule} (${f.severity}, matched “${f.evidence}”)`).join('; ')}. Read it in the
          sender&apos;s transcript before acting on it. This group cannot continue; start a new one.
        </p>
      )}
      {t.state === 'active' ? (
        <>
          <div className="console__running">
            <span className="agent-dot is-live" aria-hidden="true" />
            {t.current !== null ? `${t.log.at(-1)?.to ?? 'An agent'} is answering…` : 'Starting the next turn…'}
            <button className="btn btn--ghost" disabled={busy} onClick={on_stop}>
              Stop group
            </button>
          </div>
          <form
            className="console__compose"
            onSubmit={(e) => {
              e.preventDefault();
              if (!note.trim() || busy) return;
              void on_note(note.trim()).then((ok) => ok && set_note(''));
            }}
          >
            <textarea
              rows={2}
              maxLength={GROUP_MESSAGE}
              value={note}
              aria-label={`Add a message to group ${t.id}`}
              placeholder="Add to the conversation while it talks…"
              onChange={(e) => set_note(e.target.value)}
            />
            <div className="console__actions">
              <span className="muted">
                Each agent receives it at its next turn; it adds no turns. Guardian asks first.
              </span>
              <span className="spacer" />
              <button className="btn" type="submit" disabled={busy || !note.trim()}>
                Add message…
              </button>
            </div>
          </form>
        </>
      ) : (
        t.state === 'ended' && (
          <form
            className="console__compose"
            onSubmit={(e) => {
              e.preventDefault();
              if (!message.trim() || busy) return;
              void on_reply(message.trim(), rounds).then((ok) => ok && set_message(''));
            }}
          >
            <p className="muted">
              {t.reason?.replace(/[.!]$/, '')}. Reply to carry on: your message goes to {t.members[0]} first, and each
              agent hears what was said since its last turn.
            </p>
            <textarea
              rows={3}
              maxLength={GROUP_MESSAGE}
              value={message}
              aria-label={`Reply to group ${t.id}`}
              placeholder={`Reply to ${t.members.join(', ')}…`}
              onChange={(e) => set_message(e.target.value)}
            />
            <div className="console__actions">
              <RoundsSelect value={rounds} on_change={set_rounds} agents={t.members.length} />
              <span className="spacer" />
              <button className="btn btn--primary" type="submit" disabled={busy || !message.trim()}>
                Send to the group…
              </button>
            </div>
          </form>
        )
      )}
      <p className="muted group__note">
        Messages from <b>{DEVELOPER}</b> are yours; Spectra adds them only after you approve them in Guardian&apos;s
        window. Replies are read from each agent&apos;s own transcript, where the full prompt each one received is
        shown.
      </p>
    </>
  );
}
