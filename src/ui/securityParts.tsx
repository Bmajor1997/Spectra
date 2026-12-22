/**
 * Pieces of the security center that the detached security-activity window
 * also shows (src/panel). Everything shown comes from Guardian's native feed.
 */
import { useState, type ReactNode } from 'react';
import { clock, filterActivity, SEVERITIES, SEVERITY, type Activity, type Severity } from '../guardian/center';

export function Sev({ s }: { s: Severity }) {
  return (
    <span className={`sev sev--${s}`}>
      <span aria-hidden="true">{SEVERITY[s].glyph}</span> {SEVERITY[s].label}
    </span>
  );
}

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="card">
      <header className="card__head">
        <h2 className="card__title">{title}</h2>
      </header>
      {children}
    </article>
  );
}

export function Feed({ items, empty }: { items: Activity[]; empty: string }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  return (
    <table className="sc-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Severity</th>
          <th>Category</th>
          <th>Who</th>
          <th>Outcome</th>
          <th>Affected</th>
        </tr>
      </thead>
      <tbody>
        {items.map((a) => (
          <tr key={a.seq}>
            <td className="mono">{clock(a.atMs)}</td>
            <td>
              <Sev s={a.severity} />
            </td>
            <td>{a.category}</td>
            <td>{a.actor}</td>
            <td>{a.outcome}</td>
            <td className="mono sc-resource">{a.resource}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function LiveActivity({
  feed,
  error,
  actions,
}: {
  feed: Activity[];
  error: string | null;
  actions?: ReactNode;
}) {
  const [category, setCategory] = useState('');
  const [min, setMin] = useState<Severity>('informational');
  const categories = [...new Set(feed.map((a) => a.category))].sort();
  return (
    <Block title="Live security activity">
      <p className="muted">
        Every Guardian event since Spectra started, newest first, read from the native journal every two seconds. Kept
        in memory only; previews that look sensitive are withheld.
      </p>
      <div className="sc-filters">
        <label>
          Category{' '}
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          At least{' '}
          <select value={min} onChange={(e) => setMin(e.target.value as Severity)}>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY[s].label}
              </option>
            ))}
          </select>
        </label>
        {actions}
      </div>
      {error && <p role="alert">{error}</p>}
      <div aria-live="polite" aria-relevant="additions">
        <Feed items={filterActivity(feed, category, min)} empty="No matching events yet." />
      </div>
    </Block>
  );
}
