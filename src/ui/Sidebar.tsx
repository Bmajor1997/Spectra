import { Fragment, type ReactNode } from 'react';
import { bridge } from '../bridge';
import { useGuardianReport, guardian_status } from '../state/guardian';
import { RiskSummary } from './Risks';
import { PLANNED, useShell, type Workspace } from '../state/shell';
import { useSpectra } from '../state/store';
import { useAgents } from '../state/agents';
import { useDiagnostics } from '../state/diagnostics';
import { useViews } from '../state/views';
import { open_checks } from './Checks';
import { Emblem } from './Emblem';
import { EmergencyStop } from './Relay';
import { shown_path } from './shownPath';

/** 16 px line icons on a 16-unit grid; stroke follows the text colour. */
const ICON: Record<Workspace | 'review' | 'settings', ReactNode> = {
  review: <path d="M2.5 3h11v8H7l-3 2.5V11H2.5z" />,
  overview: <path d="M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z" />,
  explorer: (
    <>
      <circle cx="8" cy="8" r="1.6" />
      <ellipse cx="8" cy="8" rx="6.2" ry="2.6" transform="rotate(-28 8 8)" />
    </>
  ),
  communication: <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />,
  genesis: <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 9h4M8 7v4" />,
  'source-control': (
    <>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="6" r="1.5" />
      <path d="M4.5 5v6M11.5 7.5c0 2.5-4.5 2-7 3.5" />
    </>
  ),
  mission: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 8l3-2.5M8 2.5v1.5M13.5 8H12M8 13.5V12M2.5 8H4" />
    </>
  ),
  guardian: <path d="M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" />,
  agents: (
    <>
      <circle cx="4" cy="8" r="1.8" />
      <circle cx="12" cy="8" r="1.8" />
      <path d="M5.8 8h4.4M8 3v2.5M8 10.5V13" />
    </>
  ),
  timeline: <path d="M4 3v10M4 4.5h8M4 8h6M4 11.5h7" />,
  'past-conversations': <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2zM5 6h6M5 8.2h3.5" />,
  'file-history': <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3M8 7.5v2.2l1.6 1" />,
  decisions: <path d="M2.5 8.5l3 3 3-3.5M8 4.5h5.5M10 8h3.5M10 11.5h3.5" />,
  replay: <path d="M3 8a5 5 0 1 0 1.5-3.6M3 2.5v2.5h2.5M8 5v3l2 1.5" />,
  notifications: <path d="M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3zM6.5 13.5a1.6 1.6 0 0 0 3 0" />,
  settings: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 2v2M8 12v2M2 8h2M12 8h2M3.8 3.8l1.4 1.4M10.8 10.8l1.4 1.4M3.8 12.2l1.4-1.4M10.8 5.2l1.4-1.4" />
    </>
  ),
};

export const Icon = ({ id }: { id: keyof typeof ICON }) => (
  <svg className="nav__icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round">
      {ICON[id]}
    </g>
  </svg>
);

const GROUPS: { label: string; items: { id: Workspace; label: string }[] }[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'overview', label: 'Overview' },
      { id: 'explorer', label: 'Live Explorer' },
      { id: 'communication', label: 'Communication' },
      { id: 'genesis', label: 'Editor Genesis' },
      { id: 'source-control', label: 'Source Control' },
    ],
  },
  {
    label: 'Operations',
    items: [
      { id: 'mission', label: 'Mission Control' },
      { id: 'guardian', label: 'Guardian' },
      { id: 'agents', label: 'Agent Connections' },
    ],
  },
  {
    label: 'History',
    items: [
      { id: 'timeline', label: 'Activity Timeline' },
      { id: 'past-conversations', label: 'Past Conversations' },
      { id: 'file-history', label: 'File History' },
      { id: 'decisions', label: 'Decisions' },
      { id: 'replay', label: 'Replay' },
    ],
  },
  { label: 'Utility', items: [{ id: 'notifications', label: 'Notifications' }] },
];

/** Every workspace with its sidebar label, in sidebar order (also listed in the command palette). */
const visible_groups = bridge.kind === 'web'
  ? [{ label: 'Workspace', items: GROUPS.flatMap((g) => g.items).filter(({ id }) => id === 'explorer') }]
  : GROUPS;

export const WORKSPACE_ITEMS = visible_groups.flatMap((g) => g.items);

/**
 * Persistent, collapsible navigation. Shows the active repository, the local
 * runtime, Guardian's real status and the global emergency stop.
 */
export function Sidebar({ on_settings, settingsOpen }: { on_settings: () => void; settingsOpen: boolean }) {
  const workspace = useShell((s) => s.workspace);
  const repoId = useSpectra((s) => s.repoId);
  const go = useShell((s) => s.go);
  // Review is Source Control's page on its checks step.
  const reviewing = useViews((s) => s.step === 'checks' && !!s.ciTarget && s.ciTarget.repoId === repoId) && workspace === 'source-control';
  const collapsed = useShell((s) => s.collapsed);
  const set_collapsed = useShell((s) => s.set_collapsed);
  const repo = useSpectra((s) => s.model?.scene.repo);
  const changed = useSpectra((s) => s.model?.scene.stats.changed ?? 0);
  const unread = useAgents((s) => s.unread.size);
  const running = useAgents((s) =>
    repoId
      ? [...s.conversations].reduce((n, [k, c]) => n + (k.startsWith(repoId + '/') ? c.running().length : 0), 0)
      : 0,
  );
  const errors = useDiagnostics((s) => s.for_repo(repoId).filter((p) => p.severity === 'error').length);
  const guardian = useGuardianReport(repoId);
  const status = guardian_status(guardian.report, guardian.available, guardian.error);
  const badge: Partial<Record<Workspace, string>> = {
    communication: running ? `${running} working` : unread ? `${unread} unread` : '',
    'source-control': changed ? String(changed) : '',
    explorer: errors ? `${errors} errors` : '',
  };

  return (
    <nav className={`sidebar${collapsed ? ' sidebar--collapsed' : ''}`} aria-label="Spectra">
      <div className="sidebar__brand">
        <Emblem size={26} title="Spectra" />
        {!collapsed && <span className="sidebar__word">SPECTRA</span>}
        <button
          className="icon-btn sidebar__collapse"
          onClick={() => set_collapsed(!collapsed)}
          aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand navigation' : 'Collapse navigation'}
        >
          {collapsed ? '›' : '‹'}
        </button>
      </div>

      {repo && !collapsed && (
        <div className="sidebar__repo" title={shown_path(repo.root)}>
          <span className="sidebar__repo-name">{repo.name}</span>
          <span className="sidebar__repo-meta mono">
            {bridge.kind === 'web' ? `Public snapshot · ${repo.head?.slice(0, 7) ?? ''}` : repo.isGit
              ? (repo.branch ?? (repo.head ? `detached ${repo.head.slice(0, 7)}` : 'no commits'))
              : 'not a git repository'}
            {repo.worktrees.length > 1 ? ` · ${repo.worktrees.length} worktrees` : ''}
          </span>
        </div>
      )}

      <div className="sidebar__groups">
        {visible_groups.map((g) => (
          <div className="nav__group" key={g.label} role="group" aria-label={g.label}>
            {!collapsed && <div className="nav__label">{g.label}</div>}
            {g.items.map((item) => (
              <Fragment key={item.id}>
              <button
                className={`nav__item${workspace === item.id && !(reviewing && item.id === 'source-control') ? ' is-active' : ''}`}
                aria-current={workspace === item.id && !(reviewing && item.id === 'source-control') ? 'page' : undefined}
                onClick={() => {
                  if (reviewing && item.id === 'source-control') useViews.getState().set_step('changes');
                  go(item.id);
                }}
                title={collapsed ? item.label : PLANNED.has(item.id) ? `${item.label} · not available yet` : undefined}
              >
                <Icon id={item.id} />
                {!collapsed && <span className="nav__text">{item.label}</span>}
                {!collapsed && PLANNED.has(item.id) && <span className="nav__badge nav__badge--muted">soon</span>}
                {!collapsed && badge[item.id] && <span className="nav__badge">{badge[item.id]}</span>}
                {collapsed && badge[item.id] && <span className="nav__dot" aria-label={badge[item.id]} />}
              </button>
              {item.id === 'source-control' && repo?.isGit && repoId && (
                <button
                  className={`nav__item${reviewing ? ' is-active' : ''}`}
                  aria-current={reviewing ? 'page' : undefined}
                  onClick={() => open_checks(repoId)}
                  title={collapsed ? 'Review' : 'GitHub checks and workflows'}
                >
                  <Icon id="review" />
                  {!collapsed && <span className="nav__text">Review</span>}
                </button>
              )}
              </Fragment>
            ))}
          </div>
        ))}
        <button
          className={`nav__item${settingsOpen ? ' is-active' : ''}`}
          onClick={on_settings}
          aria-expanded={settingsOpen}
          title={collapsed ? 'Settings' : undefined}
        >
          <Icon id="settings" />
          {!collapsed && <span className="nav__text">Settings</span>}
        </button>
      </div>

      <div className="sidebar__foot">
        {bridge.kind !== 'web' && <button
          className={`guardian-chip guardian-chip--${status.tone}`}
          onClick={() => go('guardian')}
          title={`Guardian · ${status.label}. ${status.detail}`}
        >
          <span className="guardian-chip__dot" aria-hidden="true" />
          {!collapsed && (
            <span>
              Guardian · <strong>{status.label}</strong>
            </span>
          )}
        </button>}
        {bridge.kind !== 'web' && <RiskSummary compact={collapsed} />}
        {!collapsed && (
          <div className="sidebar__runtime muted">
            Runtime · {bridge.kind === 'web' ? 'read-only website' : bridge.kind === 'tauri' ? 'local desktop' : 'browser dev bridge (no agents)'}
          </div>
        )}
        {bridge.canRunAgents && (
          <div className={`sidebar__stop${collapsed ? ' sidebar__stop--compact' : ''}`}>
            <EmergencyStop />
          </div>
        )}
      </div>
    </nav>
  );
}
