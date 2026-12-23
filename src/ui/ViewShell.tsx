import { useEffect, useRef } from 'react';
import { bridge, type OpenedRepository } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { participant } from '../agents/participants';
import { guardianStatus, useGuardianReport } from '../state/guardian';
import { parseSessionKey } from '../state/globalSearch';
import { useAgents } from '../state/agents';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { RAIL, REVIEW_STEPS, VIEWS, WIDTHS, useViews, viewOf, type PanelWidth } from '../state/views';
import { Attention } from './Attention';
import { Emblem } from './Emblem';
import { ModeSwitch } from './ModeSwitch';
import { OperatingSwitch } from './OperatingSwitch';
import { EmergencyStop } from './Relay';
import { RepoSwitcher } from './RepoSwitcher';
import { Icon } from './Sidebar';
import { Breadcrumbs, NavButtons, SearchBox } from './TopBar';

const RAIL_ICON = {
  explorer: 'explorer',
  agents: 'communication',
  review: 'source-control',
  history: 'timeline',
} as const;

/** Four views and Settings. What must be seen from everywhere is in the title bar, not here. */
export function Rail({ onSettings, settingsOpen }: { onSettings: () => void; settingsOpen: boolean }) {
  const view = useShell((s) => viewOf(s.workspace).id);
  const open = useViews((s) => s.open);
  const changed = useSpectra((s) => s.model?.scene.stats.changed ?? 0);
  const unread = useAgents((s) => s.unread.size);
  const repoId = useSpectra((s) => s.repoId);
  const working = useAgents((s) =>
    repoId
      ? [...s.conversations].reduce((n, [k, c]) => n + (k.startsWith(repoId + '/') ? c.running().length : 0), 0)
      : 0,
  );
  const badge = {
    explorer: null,
    agents:
      working || unread
        ? {
            n: working || unread,
            text: [working && `${working} working`, unread && `${unread} unread`].filter(Boolean).join(', '),
          }
        : null,
    review: changed ? { n: changed, text: `${changed} uncommitted` } : null,
    history: null,
  };
  return (
    <nav className="rail" aria-label="Spectra">
      <Emblem size={26} title="Spectra" />
      {RAIL.map((id, i) => {
        const b = badge[id as keyof typeof badge];
        const label = VIEWS.find((v) => v.id === id)!.label;
        return (
          <button
            key={id}
            className="rail__item"
            aria-current={view === id ? 'page' : undefined}
            aria-label={b ? `${label}, ${b.text}` : label}
            title={`${label}${b ? ` · ${b.text}` : ''} (Alt+${i + 1})`}
            onClick={() => open(id)}
          >
            <Icon id={RAIL_ICON[id as keyof typeof RAIL_ICON]} />
            <span className="rail__text">{label}</span>
            {b && (
              <span className={`rail__badge${id === 'agents' && working ? ' is-working' : ''}`} aria-hidden="true">
                {b.n > 99 ? '99+' : b.n}
              </span>
            )}
          </button>
        );
      })}
      <span className="spacer" />
      <button className="rail__item" aria-expanded={settingsOpen} onClick={onSettings} title="Settings (Ctrl+,)">
        <Icon id="settings" />
        <span className="rail__text">Settings</span>
      </button>
    </nav>
  );
}

const SHOWN = 3;

/** The repository's agent sessions with something to show: working first, then unread, then the most recent. */
function AgentChips() {
  const repoId = useSpectra((s) => s.repoId);
  const version = useAgents((s) => s.version);
  const unread = useAgents((s) => s.unread);
  void version; // conversations change in place
  if (!repoId) return null;
  const sessions = [...useAgents.getState().conversations]
    .flatMap(([key, c]) => {
      const who = parseSessionKey(key, repoId);
      const at = c.entries.at(-1)?.at ?? 0;
      if (!who || !at) return [];
      const working = c.running().length > 0;
      const failed = !working && [...c.runs.values()].at(-1)?.status === 'failed';
      return [
        {
          ...who,
          key,
          at,
          working,
          unread: unread.has(key),
          state: working ? 'working' : failed ? 'failed' : 'idle',
        },
      ];
    })
    .sort((a, b) => +b.working - +a.working || +b.unread - +a.unread || b.at - a.at);
  const agents = () => useViews.getState().open('agents');
  if (!sessions.length)
    return (
      <button className="tb-chip" onClick={agents} title="No agent has worked here yet">
        Agents
      </button>
    );
  return (
    <div className="tb-agents" role="group" aria-label="Agents">
      {sessions.slice(0, SHOWN).map((s) => (
        <button
          key={s.key}
          className={`tb-chip tb-chip--${s.agent} is-${s.state}`}
          onClick={() => useAgents.getState().openSession(s.agent, s.slot)}
          title={`${AGENT_NAME[s.agent]} ${participant(s.agent, s.slot)} · ${s.state}`}
          aria-label={`${AGENT_NAME[s.agent]} ${participant(s.agent, s.slot)}, ${s.state}${s.unread ? ', unread' : ''}`}
        >
          <span className="tb-orb" aria-hidden="true" />
          {participant(s.agent, s.slot)}
          <span className="tb-long"> {s.state}</span>
          {s.unread && <span className="tb-unread" aria-hidden="true" />}
        </button>
      ))}
      {sessions.length > SHOWN && (
        <button className="tb-chip" onClick={agents} aria-label={`${sessions.length - SHOWN} more agent sessions`}>
          +{sessions.length - SHOWN}
        </button>
      )}
    </div>
  );
}

/** Which branch, and which of the worktrees, everything on screen is about. */
function Branch() {
  const repo = useSpectra((s) => s.model?.scene.repo);
  if (!repo) return null;
  const name = repo.isGit
    ? (repo.branch ?? (repo.head ? `detached ${repo.head.slice(0, 7)}` : 'no commits'))
    : 'not a git repository';
  const trees = repo.worktrees.length;
  return (
    <span className="tb-branch" title={`${name}${trees > 1 ? ` · one of ${trees} worktrees` : ''}\n${repo.root}`}>
      {repo.isGit && <span className="visually-hidden">Branch </span>}
      {name}
      {trees > 1 && ` · ${trees} worktrees`}
    </span>
  );
}

/** Repository, search, agents, Attention, and Guardian joined to Stop: on screen in every view and at every size. */
export function TitleBar({ onOpenRepository }: { onOpenRepository: (p: Promise<OpenedRepository | null>) => void }) {
  const repoId = useSpectra((s) => s.repoId);
  const open = useViews((s) => s.open);
  const guardian = useGuardianReport(repoId);
  const status = guardianStatus(guardian.report, guardian.available, guardian.error);
  const inGuardian = useShell((s) => s.workspace === 'guardian');
  return (
    <header className="titlebar">
      <RepoSwitcher onOpen={onOpenRepository} />
      <Branch />
      <SearchBox />
      <AgentChips />
      <Attention guardian={guardian} />
      <div className={`tb-guardian tb-guardian--${status.tone}`} role="group" aria-label="Guardian and stop">
        <button
          className="tb-guardian__open"
          aria-current={inGuardian ? 'page' : undefined}
          onClick={() => open('guardian')}
          title={`Guardian · ${status.label}. ${status.detail} (Alt+5)`}
          aria-label={`Guardian: ${status.label}`}
        >
          <span className="guardian-chip__dot" aria-hidden="true" />
          Guardian<span className="tb-long"> · {status.label}</span>
        </button>
        {bridge.canRunAgents && <EmergencyStop />}
      </div>
    </header>
  );
}

const WIDTH_LABEL: Record<PanelWidth, string> = {
  narrow: 'Narrow',
  half: 'Half',
  full: 'Full',
};

/** The current view's tabs, where the map is, and how much room the panel takes. */
export function ViewBar({
  onCommands,
  inspectorOpen,
  onToggleInspector,
  sizable,
}: {
  onCommands: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  /** False when the window has no room for a map beside the panel. */
  sizable: boolean;
}) {
  const workspace = useShell((s) => s.workspace);
  const go = useShell((s) => s.go);
  const view = viewOf(workspace);
  const step = useViews((s) => s.step);
  const setStep = useViews((s) => s.setStep);
  const width = useViews((s) => s.widths[view.id]) ?? useViews.getState().widthOf(view.id);
  const setWidth = useViews((s) => s.setWidth);
  return (
    <section className="viewbar" aria-label="Current view">
      <h1 className="viewbar__title">{view.label}</h1>
      {view.id === 'review' ? (
        <nav className="viewbar__tabs" aria-label="Review steps">
          {REVIEW_STEPS.map((s, i) => (
            <button
              key={s.id}
              className="viewbar__tab"
              aria-current={s.id === step ? 'step' : undefined}
              onClick={() => setStep(s.id)}
            >
              <span className="viewbar__n">{i + 1}</span> {s.label}
            </button>
          ))}
        </nav>
      ) : (
        view.tabs.length > 1 && (
          <nav className="viewbar__tabs" aria-label={`${view.label} sections`}>
            {view.tabs.map((t) => (
              <button
                key={t.workspace}
                className="viewbar__tab"
                aria-current={t.workspace === workspace ? 'page' : undefined}
                onClick={() => go(t.workspace)}
              >
                {t.label}
              </button>
            ))}
          </nav>
        )
      )}
      <span className="viewbar__gap" />
      <NavButtons onCommands={onCommands} />
      <Breadcrumbs />
      {workspace === 'explorer' ? (
        <button
          className={`btn btn--ghost${inspectorOpen ? ' is-on' : ''}`}
          aria-pressed={inspectorOpen}
          onClick={onToggleInspector}
          title="Details of the selected file or folder, and the file list"
        >
          Details
        </button>
      ) : (
        sizable && (
          <div className="segmented" role="radiogroup" aria-label="Panel width">
            {WIDTHS.map((w) => (
              <button
                key={w}
                role="radio"
                aria-checked={w === width}
                className={`segmented__btn${w === width ? ' is-on' : ''}`}
                onClick={() => setWidth(view.id, w)}
              >
                {WIDTH_LABEL[w]}
              </button>
            ))}
          </div>
        )
      )}
    </section>
  );
}

/** Live or History, in words: the map never shows the past without saying so. */
export function LiveState() {
  const past = useShell((s) => s.workspace === 'replay');
  return (
    <span className={`live-state${past ? ' is-past' : ''}`} role="status">
      <span className="live-state__dot" aria-hidden="true" />
      {past ? 'History' : 'Live'}
      {past && (
        <button className="btn btn--ghost" onClick={() => useShell.getState().go('explorer')}>
          Return to Live
        </button>
      )}
    </span>
  );
}

/** Uncommitted changes, and the way to their review. */
export function ChangesButton({ count }: { count: number }) {
  if (!count) return null;
  return (
    <button
      className="btn btn--ghost status-amber"
      onClick={() => {
        useViews.getState().setStep('changes');
        useViews.getState().open('review');
      }}
    >
      {count} uncommitted
    </button>
  );
}

/** How the map and the window are drawn: star detail and layout, in one menu. */
export function ViewMenu() {
  const root = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (root.current?.open && !root.current.contains(e.target as Node)) root.current.open = false;
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, []);
  return (
    <details
      className="viewmenu"
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !root.current?.open) return;
        e.preventDefault();
        e.stopPropagation();
        root.current.open = false;
        root.current.querySelector('summary')?.focus();
      }}
    >
      <summary className="btn btn--ghost">View</summary>
      <div className="viewmenu__pop">
        <ModeSwitch />
        <OperatingSwitch />
      </div>
    </details>
  );
}
