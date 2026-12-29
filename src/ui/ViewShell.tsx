import { CiIndicator } from './Checks';
import { useEffect, useRef, type ReactNode } from 'react';
import { bridge, type AgentKind, type OpenedRepository } from '../bridge';
import { AGENT_NAME } from '../agents/conversation';
import { LEVEL_LABEL, type Card, type Level } from '../agents/assignments';
import { GROUP_PAST, assignment_of, by_assignment } from '../agents/grouping';
import { participant } from '../agents/participants';
import { guardian_status, useGuardianReport } from '../state/guardian';
import { useFacts } from '../state/lens';
import { session_view, state_text, type SessionState } from '../agents/presence';
import { parse_session_key } from '../state/globalSearch';
import { useAgents } from '../state/agents';
import { useShell } from '../state/shell';
import { useOutside } from '../state/observed';
import { useSpectra } from '../state/store';
import { RAIL, REVIEW_STEPS, VIEWS, WIDTHS, useViews, view_of, type PanelWidth } from '../state/views';
import { Attention } from './Attention';
import { Emblem } from './Emblem';
import { FilterSwitch } from './MapFilter';
import { ModeSwitch } from './ModeSwitch';
import { OperatingSwitch } from './OperatingSwitch';
import { EmergencyStop } from './Relay';
import { RiskSummary } from './Risks';
import { RepoSwitcher } from './RepoSwitcher';
import { Icon } from './Sidebar';
import { useBoard } from './useBoard';
import { Breadcrumbs, NavButtons, SearchBox } from './TopBar';
import { shown_path } from './shownPath';

const RAIL_ICON = {
  explorer: 'explorer',
  agents: 'communication',
  review: 'source-control',
  history: 'timeline',
} as const;

/** Four views and Settings. What must be seen from everywhere is in the title bar, not here. */
export function Rail({ on_settings, settingsOpen }: { on_settings: () => void; settingsOpen: boolean }) {
  const view = useShell((s) => view_of(s.workspace).id);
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
    review: changed ? { n: changed, text: `${changed > 99 ? '99+' : changed} uncommitted` } : null,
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
            title={`${label}${b ? ` · ${b.text}` : ''} (Alt+${i + 1})`}
            onClick={() => open(id)}
          >
            <Icon id={RAIL_ICON[id as keyof typeof RAIL_ICON]} />
            {/* Its name: the label is not shown in a narrow window, and the number alone says too little. */}
            <span className="visually-hidden">{b ? `${label}, ${b.text}` : label}</span>
            <span className="rail__text" aria-hidden="true">
              {label}
            </span>
            {b && (
              <span className={`rail__badge${id === 'agents' && working ? ' is-working' : ''}`} aria-hidden="true">
                {b.n > 99 ? '99+' : b.n}
              </span>
            )}
          </button>
        );
      })}
      <span className="spacer" />
      <button className="rail__item" aria-expanded={settingsOpen} onClick={on_settings} title="Settings (Ctrl+,)">
        <Icon id="settings" />
        <span className="rail__text">Settings</span>
      </button>
    </nav>
  );
}

const SHOWN = 3;

interface Session {
  key: string;
  agent: AgentKind;
  slot: number;
  working: boolean;
  unread: boolean;
  state: SessionState;
  note: string;
  /**
   * That of its open assignment; undefined without one, or when the board could not be read. It holds for the runs
   * that start from the board, not for what is typed to the session: say so wherever it is shown.
   */
  level?: Level;
}

function SessionChip({ session: s }: { session: Session }) {
  const state = state_text(s);
  const level = s.level && LEVEL_LABEL[s.level];
  return (
    <button
      className={`tb-chip tb-chip--${s.agent} is-${s.state}`}
      onClick={() => useAgents.getState().open_session(s.agent, s.slot)}
      title={`${AGENT_NAME[s.agent]} ${participant(s.agent, s.slot)} · ${state}${s.note ? ` · ${s.note}` : ''}${level ? ` · its assignment is ${level}. That holds for runs started from the Assignment Board, not for messages you type here` : ''}`}
      aria-label={`${AGENT_NAME[s.agent]} ${participant(s.agent, s.slot)}, ${state}${level ? `, assignment level ${level}` : ''}${s.unread ? ', unread' : ''}`}
    >
      <span className="tb-orb" aria-hidden="true" />
      {participant(s.agent, s.slot)}
      <span className="tb-long"> {state}</span>
      {level && (
        <span className="tb-level">
          Task: {level.slice(0, 3)}
          <span className="tb-level__rest">{level.slice(3)}</span>
        </span>
      )}
      {s.unread && <span className="tb-unread" aria-hidden="true" />}
    </button>
  );
}

/** Past six sessions: one chip for each assignment, which opens to its sessions. */
function GroupedChips({ sessions, items }: { sessions: Session[]; items: readonly Card[] }) {
  const groups = by_assignment(sessions, items);
  const shown = groups.length > SHOWN ? groups.slice(0, SHOWN - 1) : groups;
  const rest = groups.slice(shown.length).flatMap((g) => g.sessions);
  const chips = [...shown, ...(rest.length ? [{ id: -1, label: 'Others', sessions: rest }] : [])];
  return (
    <div className="tb-agents tb-agents--grouped" role="group" aria-label="Agents">
      {chips.map((g) => {
        // With nothing assigned there is one group, and it is simply the agents.
        const label = g.id === null && chips.length === 1 ? 'Agents' : g.label;
        const working = g.sessions.filter((s) => s.working).length;
        const held = g.sessions.filter((s) => s.state === 'quarantined').length;
        const unread = g.sessions.some((s) => s.unread);
        const n = `${g.sessions.length} sessions${held ? `, ${held} quarantined` : ''}${working ? `, ${working} working` : ''}${unread ? ', unread' : ''}`;
        return (
          <Popover
            key={g.id ?? 'none'}
            className="tb-group"
            summary={
              <summary
                className={`tb-chip${held ? ' is-quarantined' : working ? ' is-working' : ''}`}
                title={`${label} · ${n}`}
                aria-label={`${label}, ${n}`}
              >
                {(held > 0 || working > 0) && <span className="tb-orb" aria-hidden="true" />}
                <span className="tb-group__name">{label}</span>
                {g.sessions.length}
                {held > 0 ? (
                  <span className="tb-long"> · {held} quarantined</span>
                ) : (
                  working > 0 && <span className="tb-long"> · {working} working</span>
                )}
                {unread && <span className="tb-unread" aria-hidden="true" />}
              </summary>
            }
          >
            <div className="tb-group__pop">
              {g.sessions.map((s) => (
                <SessionChip key={s.key} session={s} />
              ))}
            </div>
          </Popover>
        );
      })}
    </div>
  );
}

/** The repository's agent sessions with something to show: working first, then unread, then the most recent. */
function AgentChips() {
  const repoId = useSpectra((s) => s.repoId);
  return repoId && <RepoChips key={repoId} repoId={repoId} />;
}

const NO_CARDS: readonly Card[] = [];
function RepoChips({ repoId }: { repoId: string }) {
  const { board } = useBoard(repoId);
  const items = board?.items ?? NO_CARDS;
  const version = useAgents((s) => s.version);
  const unread = useAgents((s) => s.unread);
  const facts = useFacts();
  void version; // conversations change in place
  const sessions = [...useAgents.getState().conversations]
    .flatMap(([key, c]): (Session & { at: number })[] => {
      const who = parse_session_key(key, repoId);
      const at = c.entries.at(-1)?.at ?? 0;
      if (!who || !at) return [];
      const working = c.running().length > 0;
      return [
        {
          ...who,
          key,
          at,
          working,
          unread: unread.has(key),
          level: assignment_of(items, who)?.level,
          ...session_view(participant(who.agent, who.slot), c, facts),
        },
      ];
    })
    .sort(
      (a, b) =>
        +(b.state === 'quarantined') - +(a.state === 'quarantined') ||
        +b.working - +a.working ||
        +b.unread - +a.unread ||
        b.at - a.at,
    );
  const agents = () => useViews.getState().open('agents');
  if (!sessions.length)
    return (
      <button className="tb-chip" onClick={agents} title="No agent has worked here yet">
        Agents
      </button>
    );
  if (sessions.length > GROUP_PAST) return <GroupedChips sessions={sessions} items={items} />;
  return (
    <div className="tb-agents" role="group" aria-label="Agents">
      {sessions.slice(0, SHOWN).map((s) => (
        <SessionChip key={s.key} session={s} />
      ))}
      {sessions.length > SHOWN && (
        <button className="tb-chip" onClick={agents} aria-label={`${sessions.length - SHOWN} more agent sessions`}>
          +{sessions.length - SHOWN}
        </button>
      )}
    </div>
  );
}

/** Agents that Spectra did not start: seen, never controlled, so a hollow chip that says so. */
function OutsideChips() {
  const outside = useOutside(useSpectra((s) => s.repoId));
  if (!outside.length) return null;
  return (
    <div className="tb-agents" role="group" aria-label="Agents started outside Spectra">
      {outside.map((o) => {
        const name = `${AGENT_NAME[o.agent]}${o.sessions > 1 ? ` ×${o.sessions}` : ''}`;
        const does = o.working ? 'working' : 'idle';
        return (
          <button
            key={o.agent}
            className={`tb-chip tb-chip--outside tb-chip--${o.agent}`}
            onClick={() => useShell.getState().go('agents')}
            title={`${name} was started outside Spectra · ${does}. Spectra only sees it: neither Stop nor Guardian controls it.`}
            aria-label={`${name}, not controlled, started outside Spectra, ${does}`}
          >
            <span className="tb-orb" aria-hidden="true" />
            {name}
            <span className="tb-long"> not controlled</span>
          </button>
        );
      })}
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
    <span className="tb-branch" title={`${name}${trees > 1 ? ` · one of ${trees} worktrees` : ''}\n${shown_path(repo.root)}`}>
      {repo.isGit && <span className="visually-hidden">Branch </span>}
      {name}
      {trees > 1 && ` · ${trees} worktrees`}
    </span>
  );
}

/** Repository, search, agents, Attention, and Guardian joined to Stop: on screen in every view and at every size. */
export function TitleBar({ on_open_repository }: { on_open_repository: (p: Promise<OpenedRepository | null>) => void }) {
  const repoId = useSpectra((s) => s.repoId);
  const open = useViews((s) => s.open);
  const guardian = useGuardianReport(repoId);
  const status = guardian_status(guardian.report, guardian.available, guardian.error);
  const inGuardian = useShell((s) => s.workspace === 'guardian');
  return (
    <header className="titlebar">
      <RepoSwitcher on_open={on_open_repository} />
      <Branch />
      <CiIndicator />
      <SearchBox />
      <AgentChips />
      <OutsideChips />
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
        <RiskSummary />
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
  on_commands,
  inspectorOpen,
  on_toggle_inspector,
  sizable,
}: {
  on_commands: () => void;
  inspectorOpen: boolean;
  on_toggle_inspector: () => void;
  /** False when the window has no room for a map beside the panel. */
  sizable: boolean;
}) {
  const workspace = useShell((s) => s.workspace);
  const go = useShell((s) => s.go);
  const view = view_of(workspace);
  const step = useViews((s) => s.step);
  const set_step = useViews((s) => s.set_step);
  const width = useViews((s) => s.widths[view.id]) ?? useViews.getState().width_of(view.id);
  const set_width = useViews((s) => s.set_width);
  const list = useViews((s) => s.list);
  const set_list = useViews((s) => s.set_list);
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
              onClick={() => set_step(s.id)}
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
      <NavButtons on_commands={on_commands} />
      <Breadcrumbs />
      {workspace === 'explorer' ? (
        <>
          <div className="segmented" role="radiogroup" aria-label="Show the repository as">
            {[false, true].map((l) => (
              <button
                key={String(l)}
                role="radio"
                aria-checked={l === list}
                className={`segmented__btn${l === list ? ' is-on' : ''}`}
                onClick={() => set_list(l)}
              >
                {l ? 'List' : 'Map'}
              </button>
            ))}
          </div>
          <button
            className={`btn btn--ghost${inspectorOpen ? ' is-on' : ''}`}
            aria-pressed={inspectorOpen}
            onClick={on_toggle_inspector}
            title="Details of the selected file or folder, and the file list"
          >
            Details
          </button>
        </>
      ) : (
        sizable && (
          <div className="segmented" role="radiogroup" aria-label="Panel width">
            {WIDTHS.map((w) => (
              <button
                key={w}
                role="radio"
                aria-checked={w === width}
                className={`segmented__btn${w === width ? ' is-on' : ''}`}
                onClick={() => set_width(view.id, w)}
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
        useViews.getState().set_step('changes');
        useViews.getState().open('review');
      }}
    >
      {count} uncommitted
    </button>
  );
}

/** A button that opens a small panel; a click elsewhere or Escape closes it. */
function Popover({ className, summary, children }: { className: string; summary: ReactNode; children: ReactNode }) {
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
      className={className}
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !root.current?.open) return;
        e.preventDefault();
        e.stopPropagation();
        root.current.open = false;
        root.current.querySelector('summary')?.focus();
      }}
    >
      {summary}
      {children}
    </details>
  );
}

/** How the map and the window are drawn: star detail and layout, in one menu. */
export function ViewMenu() {
  return (
    <Popover className="viewmenu" summary={<summary className="btn btn--ghost">View</summary>}>
      <div className="viewmenu__pop">
        <ModeSwitch />
        <FilterSwitch />
        <OperatingSwitch />
      </div>
    </Popover>
  );
}
