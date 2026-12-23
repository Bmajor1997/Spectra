import { useEffect, useRef } from 'react';
import { bridge } from '../bridge';
import { relay } from '../agents/relay';
import { useCenter } from '../guardian/center';
import { useAgents } from '../state/agents';
import { decisions, type Decision } from '../state/attention';
import { guardianAlerts, useGuardian, type useGuardianReport } from '../state/guardian';
import { criticalUnread, useNotifications } from '../state/notifications';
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

function follow(to: Decision['to']) {
  useNotifications.getState().setOpen(false);
  if (to === 'review') {
    useViews.getState().setStep('changes');
    return useShell.getState().go('source-control');
  }
  if (to === 'handoffs') return useShell.getState().go('mission');
  useCenter
    .getState()
    .go(to === 'approvals' ? 'Authorizations' : to === 'incidents' ? 'Threats and Incidents' : 'Overview');
  useShell.getState().go('guardian');
}

/** One place for what needs you: decisions first, then unread notices. */
export function Attention({ guardian }: { guardian: ReturnType<typeof useGuardianReport> }) {
  const repoId = useSpectra((s) => s.repoId);
  const conflicts = useSpectra((s) => s.model?.nodes.filter((n) => n.change === 'conflicted').length ?? 0);
  const items = useNotifications((s) => s.items);
  const open = useNotifications((s) => s.open);
  const setOpen = useNotifications((s) => s.setOpen);
  const markRead = useNotifications((s) => s.markRead);
  const held = useGuardian((s) => (s.repo === repoId ? (s.snapshot?.heldTalks ?? 0) : 0));
  useAgents((s) => s.version); // Relay records change in place and bump this.
  const approvals = usePending();
  const waiting = decisions({
    approvals,
    handoffs: relay.records.filter((a) => a.repo === repoId && a.status === 'pending').length,
    alerts: guardianAlerts(guardian.report, guardian.available, guardian.error),
    heldTalks: held,
    conflicts,
  });
  const unread = items.filter((n) => !n.read);
  const urgent = waiting.some((d) => d.tone === 'error') || criticalUnread(items) > 0;
  const total = waiting.length + unread.length;
  // Going somewhere else, by key or by link, puts the tray away.
  const workspace = useShell((s) => s.workspace);
  useEffect(() => setOpen(false), [workspace, setOpen]);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open, setOpen]);
  return (
    <div
      className="attention"
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        className={`tb-chip${total ? (urgent ? ' tb-chip--urgent' : ' tb-chip--waiting') : ''}`}
        aria-expanded={open}
        aria-label={`Attention: ${waiting.length} waiting for you, ${unread.length} unread`}
        onClick={() => setOpen(!open)}
      >
        Attention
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
                  <button className="btn" onClick={() => follow(d.to)}>
                    {LEAD[d.to]}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="tray__row">
            <h2 className="tray__h">New</h2>
            {unread.length > 0 && (
              <button className="btn btn--ghost" onClick={() => markRead()}>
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
              setOpen(false);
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
