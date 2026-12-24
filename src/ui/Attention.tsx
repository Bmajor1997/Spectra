import { useEffect, useRef } from 'react';
import { bridge } from '../bridge';
import { relay } from '../agents/relay';
import { useCenter } from '../guardian/center';
import { useAgents } from '../state/agents';
import { pending_decisions, type Decision } from '../state/attention';
import { guardian_alerts, type useGuardianReport } from '../state/guardian';
import { critical_unread, useNotifications } from '../state/notifications';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { useViews } from '../state/views';
import { usePending } from './NotificationCenter';
import { NoticeList } from './Notifications';

const LEAD: Record<Decision['to'], string> = {
  approvals: 'Show approvals',
  incidents: 'Show incidents',
  guardian: 'Open Guardian',
  handoffs: 'Show handoffs',
  review: 'Open Review',
};

function go_to_decision({ to, incident }: Decision) {
  useNotifications.getState().set_open(false);
  if (to === 'review') {
    useViews.getState().set_step('changes');
    return useShell.getState().go('source-control');
  }
  if (to === 'handoffs') return useShell.getState().go('mission');
  useCenter
    .getState()
    .go(to === 'approvals' ? 'Authorizations' : to === 'incidents' ? 'Threats and Incidents' : 'Overview', incident);
  useShell.getState().go('guardian');
}

/** One place for what needs you: decisions first, then unread notices. */
export function Attention({ guardian }: { guardian: ReturnType<typeof useGuardianReport> }) {
  const repoId = useSpectra((s) => s.repoId);
  const conflicts = useSpectra((s) => s.model?.nodes.filter((n) => n.change === 'conflicted').length ?? 0);
  const items = useNotifications((s) => s.items);
  const open = useNotifications((s) => s.open);
  const set_open = useNotifications((s) => s.set_open);
  const mark_read = useNotifications((s) => s.mark_read);
  useAgents((s) => s.version); // Relay records change in place and bump this.
  const approvals = usePending();
  const waiting = pending_decisions({
    approvals,
    handoffs: relay.records.filter((a) => a.repo === repoId && a.status === 'pending').length,
    alerts: guardian_alerts(guardian.report, guardian.available, guardian.error),
    heldTalks: guardian.report?.heldTalks ?? 0,
    conflicts,
  });
  const unread = items.filter((n) => !n.read);
  const urgent = waiting.some((d) => d.tone === 'error') || critical_unread(items) > 0;
  const total = waiting.length + unread.length;
  // Going somewhere else, by key or by link, puts the tray away.
  const workspace = useShell((s) => s.workspace);
  useEffect(() => set_open(false), [workspace, set_open]);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) set_open(false);
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open, set_open]);
  return (
    <div
      className="attention"
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        e.stopPropagation();
        set_open(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        className={`tb-chip${total ? (urgent ? ' tb-chip--urgent' : ' tb-chip--waiting') : ''}`}
        aria-expanded={open}
        aria-label={`Attention${total ? ` ${total > 99 ? '99+' : total}` : ''}: ${waiting.length} waiting for you, ${unread.length} unread`}
        onClick={() => set_open(!open)}
      >
        Attention{' '}
        {total > 0 && <span className="tb-count">{total > 99 ? '99+' : total}</span>}
      </button>
      {open && (
        <section className="tray" role="dialog" aria-label="Attention">
          <h2 className="tray__h">Waiting for you</h2>
          {bridge.canRunAgents && approvals === null && (
            <p className="tone-error">Guardian’s pending approvals could not be read.</p>
          )}
          {waiting.length === 0 ? (
            <p className="muted">
              {bridge.canRunAgents
                ? 'Nothing needs a decision.'
                : 'No conflicts. Approvals need the Spectra desktop app.'}
            </p>
          ) : (
            <ul className="tray__list">
              {waiting.map((d) => (
                <li key={d.id} className={`tray__item tray__item--${d.tone}`}>
                  <strong>{d.title}</strong>
                  <span className="muted">{d.detail}</span>
                  <button className="btn" onClick={() => go_to_decision(d)}>
                    {LEAD[d.to]}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="tray__row">
            <h2 className="tray__h">New</h2>
            {unread.length > 0 && (
              <button className="btn btn--ghost" onClick={() => mark_read()}>
                Mark all read
              </button>
            )}
          </div>
          {unread.length === 0 ? (
            <p className="muted">No unread notices.</p>
          ) : (
            <NoticeList items={unread} repoId={repoId} />
          )}
          <button
            className="btn"
            onClick={() => {
              set_open(false);
              useShell.getState().go('notifications');
            }}
          >
            All notices and notification rules
          </button>
        </section>
      )}
    </div>
  );
}
