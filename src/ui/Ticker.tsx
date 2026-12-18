import { AGENT_NAME } from '../agents/conversation';
import { useAgents } from '../state/agents';
import { useSpectra } from '../state/store';

const WHO: Record<string, string> = { ...AGENT_NAME, human: 'You' };

/** The latest agent activity, for the compact monitor. Read-only. */
export function Ticker() {
  const repoId = useSpectra((s) => s.repoId);
  useAgents((s) => s.version);
  const conversation = repoId ? useAgents.getState().conversation(useAgents.getState().key()) : null;
  const entries = conversation?.entries.slice(-4) ?? [];
  const running = conversation?.running().length ?? 0;
  return (
    <section className="ticker" aria-label="Recent agent activity" aria-live="polite">
      {entries.length === 0 ? (
        <div className="console__empty">No agent activity yet.</div>
      ) : (
        <ul className="ticker__list">
          {entries.map((e) => (
            <li key={e.id} className={`entry entry--${e.speaker} entry--${e.kind}${e.ok === false ? ' is-bad' : ''}`}>
              <span className="entry__who">{WHO[e.speaker] ?? e.speaker}</span>
              <span className="entry__text">{e.text}</span>
            </li>
          ))}
        </ul>
      )}
      {running > 0 && <div className="console__running">{running} working…</div>}
    </section>
  );
}
