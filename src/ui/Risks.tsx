import { useEffect, useRef, useState } from 'react';
import { format_date_time, LEVELS, type Level } from '../guardian/center';
import { standing_of, type Incident } from '../guardian/incidents';
import { capitalize, files_of, count_risks } from '../scene/risks';
import { guardian_status, useGuardian, useGuardianReport } from '../state/guardian';
import { useLens, useOpenRisks } from '../state/lens';
import { accept_lost, go_to_risk, show_risk, go_to_map, useRiskFeed, useRiskList } from '../state/risks';
import { useSpectra } from '../state/store';
import { show_problems } from '../state/views';
import { open_guardian } from './menus';

const WORST_FIRST = [...LEVELS].reverse();
/** Rows drawn at first, and added each time more are asked for; the counts are of all. */
const ROWS = 100;

export function RiskWord({ level }: { level: Level }) {
  return (
    <span className={`risk-word risk--${level}`}>
      <span className="risk-dot" aria-hidden="true" /> {capitalize(level)}
    </span>
  );
}

/** What is known about risks here, so that an empty list is never read as safe. */
export function useKnown() {
  const { scans, failed, lost, talksFailed } = useRiskFeed();
  const repoId = useSpectra((s) => s.repoId);
  const guardian = useGuardian((s) => s.repo === repoId && !!s.snapshot) && !talksFailed;
  const newest = scans?.length ? scans.reduce((a, b) => (b.atMs > a.atMs ? b : a)) : null;
  const last = newest && newest.atMs;
  const holes = (scans ?? []).flatMap((s) => [
    ...(s.incomplete ? [`${s.tool}'s report was cut off or it failed: there may be more.`] : []),
    ...(s.unplaced ? [`${s.unplaced} of ${s.tool}'s results name no file in this repository and are not listed.`] : []),
    ...(s.leftOut ? [`${s.leftOut} less serious ones of ${s.tool} are not kept.`] : []),
  ]);
  return {
    /** Its report, and the conversations it holds, could be read. */
    guardian,
    lost,
    /** Something was looked at whole, and the answer and Guardian's report could be read. */
    sure: !failed && !lost && guardian && !!newest && !newest.incomplete && !newest.unplaced,
    scans: failed
      ? 'The saved findings could not be read: there may be more than are listed here.'
      : scans === null
        ? 'Security scans need the desktop app.'
        : last === null
          ? 'No security scan has been run here, so nothing is known about its code. Run a scanner in Problems.'
          : `Last scan ${format_date_time(last)}: ${[...new Set(scans.map((s) => s.tool))].join(', ')}. ${holes.length ? `${holes.join(' ')} ` : ''}It says nothing about later changes.`,
  };
}

/** Beside Guardian, in every view: how many risks are open in the whole repository, whatever the map shows. */
export function RiskSummary({ compact = false }: { compact?: boolean }) {
  const all = count_risks(useOpenRisks());
  const { sure } = useKnown();
  const open = useRiskList((s) => s.open);
  const repoId = useSpectra((s) => s.repoId);
  if (!repoId) return null;
  const n = all?.ids.length ?? 0;
  const parts = all ? WORST_FIRST.filter((l) => all.counts[l]) : [];
  const words = all
    ? `${n} unresolved security ${n === 1 ? 'risk' : 'risks'}: ${parts.map((l) => `${all.counts[l]} ${l}`).join(', ')}${sure ? '' : '. There may be more, or some may be resolved'}`
    : sure
      ? 'No open security risks in the last scan'
      : 'Security risks are not known';
  return (
    <button
      className={`risk-summary${all ? ` has-risks risk--${all.worst}` : ''}`}
      aria-expanded={open}
      title={`${words}. Open the list`}
      onClick={() => useRiskList.setState({ open: !open, only: null, level: null })}
    >
      {all ? (
        compact ? (
          <>
            <span className="risk-dot" aria-hidden="true" /> {n}
            <span className="visually-hidden"> {words.replace(/^\d+ /, '')}</span>
          </>
        ) : (
          [
            ...parts.map((l) => (
              <span key={l} className={`risk-count risk--${l}`}>
                <span className="risk-dot" aria-hidden="true" />
                {all.counts[l]}
                <span className="visually-hidden"> {l},</span>
              </span>
            )),
            <span key="said" className="visually-hidden">
              unresolved security risks
            </span>,
            !sure && (
              <span key="sure" className="muted">
                Not sure
              </span>
            ),
          ]
        )
      ) : (
        <span className="muted">
          {compact ? '–' : sure ? 'None in last scan' : 'Risks not known'}
          <span className="visually-hidden">. {words}</span>
        </span>
      )}
    </button>
  );
}

export function RiskRows({ risks, on_open }: { risks: readonly Incident[]; on_open: (i: Incident) => void }) {
  const current = useRiskList((s) => s.current);
  const [rows, set_rows] = useState(ROWS);
  return (
    <ul className="plain risk-rows">
      {risks.slice(0, rows).map((r) => (
        <li key={r.id} className={r.id === current ? 'is-current' : undefined}>
          <button className="risk-row" onClick={() => on_open(r)} title="Open the incident in Guardian">
            <RiskWord level={r.severity} />
            <span className="risk-row__title">{r.title}</span>
            <span className="risk-row__facts">
              <span className="mono">{files_of(r)[0] ?? 'no file known'}</span> · {standing_of(r)}
              {r.since && ` · since ${format_date_time(r.since)}`}
            </span>
          </button>
          {files_of(r).length > 0 && (
            <button
              className="btn btn--ghost"
              aria-label={`Show on the map: ${files_of(r)[0]}`}
              onClick={() => show_risk(r)}
            >
              Show
            </button>
          )}
        </li>
      ))}
      {risks.length > rows && (
        <li>
          <button className="btn" onClick={() => set_rows(rows + ROWS)}>
            Show {Math.min(ROWS, risks.length - rows)} more of {risks.length - rows}
          </button>
        </li>
      )}
    </ul>
  );
}

/** Every open risk, or those of one place or severity: from the summary, a beacon or the palette. */
export function RiskPanel() {
  const { open, only, level } = useRiskList();
  const risks = useOpenRisks();
  const repoId = useSpectra((s) => s.repoId);
  const guardian = useGuardianReport(open ? repoId : null);
  const status = guardian_status(guardian.report, guardian.available, guardian.error);
  const known = useKnown();
  const { filter, level: mapLevel, only: mapOnly, focusRisks, set_filter } = useLens();
  const [error, set_error] = useState('');
  const box = useRef<HTMLElement>(null);
  const before = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return;
    before.current = document.activeElement;
    box.current?.focus({ preventScroll: true });
    return () => (before.current as HTMLElement | null)?.focus?.({ preventScroll: true });
  }, [open]);
  if (!open || !repoId) return null;
  const close = () => useRiskList.setState({ open: false });
  const all = count_risks(risks);
  const ids = only && new Set(only.ids);
  const here = ids ? risks.filter((r) => ids.has(r.id)) : risks;
  const shown = level ? here.filter((r) => r.severity === level) : here;
  const placed = shown.some((r) => files_of(r).length);
  const filtered = filter === 'risks' && mapLevel === level && mapOnly?.ids.join() === only?.ids.join();
  return (
    <section
      className="risk-panel"
      role="dialog"
      aria-label="Security risks"
      tabIndex={-1}
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        close();
      }}
    >
      <div className="risk-panel__head">
        <h2>Security risks</h2>
        <button className="btn btn--ghost" onClick={close} aria-label="Close security risks">
          ✕
        </button>
      </div>
      <p className={known.sure && status.tone === 'ok' ? 'muted' : 'risk-panel__unsure'}>
        Guardian: {status.label}. {!known.guardian && 'What it holds may have changed since it could last be read. '}
        {known.scans}
      </p>
      {known.lost && (
        <p>
          Some saved findings were lost with a damaged file, and which scans they were from is not known.{' '}
          <button
            className="tl-link"
            onClick={() => {
              set_error('');
              accept_lost(repoId).catch((e: unknown) => set_error(String(e)));
            }}
          >
            I have run my scans again
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="risk-panel__counts" role="group" aria-label="In the whole repository">
        <button
          className="btn"
          aria-pressed={!level && !only}
          onClick={() => useRiskList.setState({ level: null, only: null })}
        >
          All {risks.length}
        </button>
        {WORST_FIRST.map((l) => (
          <button
            key={l}
            className="btn"
            aria-pressed={level === l}
            onClick={() => useRiskList.setState({ level: level === l ? null : l, only: null })}
          >
            <RiskWord level={l} /> {all?.counts[l] ?? 0}
          </button>
        ))}
      </div>
      <div className="risk-panel__do" role="group" aria-label="On the map">
        <button className="btn" disabled={!placed} onClick={() => go_to_risk(shown, 'worst')}>
          Most serious
        </button>
        <button className="btn" disabled={!placed} onClick={() => go_to_risk(shown, -1)}>
          Previous
        </button>
        <button className="btn" disabled={!placed} onClick={() => go_to_risk(shown, 1)}>
          Next
        </button>
        <button
          className="btn"
          disabled={!placed}
          onClick={() => {
            go_to_map();
            useSpectra.getState().overview();
          }}
        >
          Show all places
        </button>
        <button
          className="btn"
          aria-pressed={focusRisks}
          title="Everything without a risk recedes"
          onClick={() => useLens.setState({ focusRisks: !focusRisks })}
        >
          Security focus
        </button>
        <button
          className="btn"
          aria-pressed={filtered}
          title="Draw only the files with these risks and their folders"
          onClick={() => {
            go_to_map();
            if (filtered) set_filter('all');
            else set_filter('risks', level, only);
          }}
        >
          Only these on the map
        </button>
      </div>
      {only && (
        <p>
          {here.length} at <span className="mono">{only.name}</span>, of {risks.length} in the repository.
        </p>
      )}
      {shown.length ? (
        <RiskRows
          risks={shown}
          on_open={(r) => {
            close();
            open_guardian('Threats and Incidents', r.id);
          }}
        />
      ) : (
        <p>
          {risks.length
            ? 'None of these. Others are open: see the counts.'
            : known.sure
              ? 'The last scan reported none, and Guardian holds nothing. That does not prove that there are none.'
              : 'None are known, which does not mean that there are none.'}{' '}
          <button className="tl-link" onClick={() => (close(), show_problems(true))}>
            Open Problems to run a scan
          </button>
        </p>
      )}
    </section>
  );
}
