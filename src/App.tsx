import { connect_observed } from './state/observed';
import { connect_genesis, useGenesis } from './state/genesis';
import { source_columns } from './ui/layout';
import { EmergencyStop } from './ui/Relay';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { bridge, type LibraryItem, type OpenedRepository } from './bridge';
import { Viewport } from './render/Viewport';
import { useSpectra } from './state/store';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { dock_sizes, grid_template, LIMITS, resolve_columns, type Dock } from './ui/layout';
import { Splitter } from './ui/Splitter';
import { Inspector } from './ui/Inspector';
import { connect_agent_events, useAgents } from './state/agents';
import { connect_history, useHistory } from './state/history';
import { connect_watcher, useWatch } from './state/watch';
import { connect_notifications } from './state/notifications';
import { NotificationCenter } from './ui/NotificationCenter';
import { connect_unsaved_report } from './state/unsavedReport';
import { connect_guardian_activity } from './guardian/alerts';
import { AgentConsole } from './ui/AgentConsole';
import { Problems } from './ui/Problems';
import { connect_diagnostics, useDiagnostics } from './state/diagnostics';
import { ModeSwitch } from './ui/ModeSwitch';
import { OperatingSwitch } from './ui/OperatingSwitch';
import { surfaces } from './ui/operating';
import { Ticker } from './ui/Ticker';
import { Settings } from './ui/Settings';
import { TopBar } from './ui/TopBar';
import { GuardianBanner } from './ui/GuardianBanner';
import { Emblem } from './ui/Emblem';
import { Sidebar } from './ui/Sidebar';
import { TimelinePage } from './ui/Timeline';
import { FilterNote, ProtectionNote } from './ui/MapFilter';
import { MapList } from './ui/MapList';
import { useGuardianSnapshot } from './state/guardian';
import { useExchangeFeed } from './state/lens';
import { useRiskReader } from './state/risks';
import { RiskPanel } from './ui/Risks';
import { DecisionsPage, FileHistoryPage, PastConversationsPage } from './ui/HistoryPages';
import { ReplayDock } from './ui/ReplayWorkspace';
import { ConnectionsPage, GuardianPage, MissionPage, Overview, PlannedPage, SourceControlPage } from './ui/Workspaces';
import { PLANNED, hides_console, is_page, useShell, type Workspace } from './state/shell';
import { Notifications } from './ui/Notifications';
import { Onboarding, SetupGuideButton } from './ui/Onboarding';
import { CommandPalette } from './ui/CommandPalette';
import { palette_shortcut, usePalette } from './ui/palette';
import { ContextMenu, useContextMenu } from './ui/ContextMenu';
import { node_menu } from './ui/menus';
import { command_for } from './ui/shortcuts';
import { ShortcutsDialog, useShortcutsDialog } from './ui/ShortcutsDialog';
import { WORKSPACE_ITEMS } from './ui/Sidebar';
import { ChangesButton, LiveState, Rail, TitleBar, ViewBar, ViewMenu } from './ui/ViewShell';
import { NUMBERED, ONE_AT_A_TIME, map_beside, panel_pixels, show_problems, useViews, view_of } from './state/views';
import { PanelNotice } from './ui/Detached';
import { connect_panels } from './state/panels';

const SourcePanel = lazy(() => import('./ui/SourcePanel'));
const GenesisPage = lazy(() => import('./ui/Genesis'));
import { FindInFiles } from './ui/FindInFiles';
import { shown_path } from './ui/shownPath';
import { useFind } from './state/search';

function Welcome({
  on_open,
  error,
  library,
  on_choose,
}: {
  on_open: () => void;
  error: string | null;
  library: LibraryItem[];
  on_choose: (key: string) => void;
}) {
  return (
    <main className="welcome">
      <Emblem size={72} />
      <h1 className="welcome__word">SPECTRA</h1>
      <p className="welcome__tag">Intelligence in motion.</p>
      {bridge.kind === 'web' ? (
        <p className="welcome__position">Explore a read-only snapshot of Spectra’s public source.</p>
      ) : (
        <>
          <p className="welcome__position">Your AI development command center.</p>
          <p className="welcome__support">Communicate. Collaborate. Observe. Control.</p>
        </>
      )}
      {bridge.canPick && (
        <button className="btn btn--primary" onClick={on_open}>
          Open repository…
        </button>
      )}
      <SetupGuideButton />
      {library.length > 0 && (
        <>
          <h2 className="welcome__heading">{bridge.kind === 'web' ? 'Published repositories' : 'Recent repositories'}</h2>
          <ul className="welcome__list">
            {library.map((c) => (
              <li key={c.key}>
                <button
                  className="btn welcome__repo"
                  disabled={!c.available}
                  onClick={() => on_choose(c.key)}
                  title={shown_path(c.path)}
                >
                  {c.favorite && <span aria-label="favorite">★ </span>}
                  {c.name}
                  <span className="mono welcome__path">{c.available ? shown_path(c.path) : 'folder not found'}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}

/** Open or close the console; from a workspace that does not show it, go where it does. */
function toggle_console() {
  const agents = useAgents.getState();
  const shell = useShell.getState();
  const away = surfaces(useSpectra.getState().prefs.operating).navigation && hides_console(shell.workspace);
  if (away) shell.go(shell.views ? 'communication' : 'explorer');
  agents.set_console(away || !agents.consoleOpen);
}

export default function App() {
  const model = useSpectra((s) => s.model);
  const repoId = useSpectra((s) => s.repoId);
  useGuardianSnapshot();
  useExchangeFeed();
  useRiskReader();
  const loading = useSpectra((s) => s.loading);
  const error = useSpectra((s) => s.error);
  const source = useSpectra((s) => s.source);
  const beside = useSpectra((s) => s.beside);
  const st = useSpectra.getState;
  const [fps, set_fps] = useState(0);
  const mapList = useViews((s) => s.list);
  const [settingsOpen, set_settings_open] = useState(false);
  const [library, set_library] = useState<LibraryItem[]>([]);
  const panels = useSpectra((s) => s.prefs.panels);
  const set_prefs = useSpectra((s) => s.set_prefs);
  const workspaceRef = useRef<HTMLElement>(null);
  const [workspaceWidth, set_workspace_width] = useState(() => window.innerWidth);
  const [workspaceHeight, set_workspace_height] = useState(() => window.innerHeight);
  const [inspectorOverlay, set_inspector_overlay] = useState(false);
  const unread = useAgents((s) => s.unread.size);
  const consoleOpen = useAgents((s) => s.consoleOpen);
  const set_console = useAgents((s) => s.set_console);
  const runningAgents = useAgents(
    (s) => (
      s.version,
      repoId
        ? [...s.conversations].reduce((n, [k, c]) => n + (k.startsWith(repoId + '/') ? c.running().length : 0), 0)
        : 0
    ),
  );

  // Agent run events (desktop only) drive the transcript, activity and the agents' cores.
  useEffect(() => connect_agent_events(), []);
  // Sessions started outside Spectra, through hooks the developer installed (observation only).
  useEffect(() => connect_observed(), []);
  // Transcripts are kept on this device (desktop only, can be turned off in the console).
  useEffect(
    () =>
      connect_history(
        (changed) => useAgents.subscribe((s, p) => s.version !== p.version && changed()),
        () => useAgents.getState().conversations,
      ),
    [],
  );
  // Editor Genesis: the repository on screen is walked for created, changed, renamed and deleted files.
  useEffect(() => connect_genesis(), []);
  useEffect(() => {
    if (repoId) void useGenesis.getState().watch(repoId);
    if (repoId) useHistory.getState().load(repoId).catch(() => {});
  }, [repoId]);
  // Check results and git conflicts drive the problems list and star states.
  useEffect(() => connect_diagnostics(), []);
  // Files changed on disk rescan the open repository (desktop only).
  useEffect(() => connect_watcher(), []);
  const watch = useWatch((s) => s.state);
  // Finished runs and checks become in-app notifications (desktop only).
  useEffect(() => connect_notifications(), []);
  useEffect(() => connect_guardian_activity(), []);
  // Quitting, closing or updating asks before unsaved editor edits are lost.
  useEffect(() => connect_unsaved_report(), []);
  const problemsOpen = useDiagnostics((s) => s.panelOpen);
  const set_problems = useDiagnostics((s) => s.set_panel);
  const problemCounts = useDiagnostics((s) => {
    const list = s.for_repo(repoId);
    return `${list.filter((p) => p.severity === 'error').length}/${list.filter((p) => p.severity === 'warning').length}`;
  });
  const checking = useDiagnostics((s) => (repoId ? (s.runs.get(repoId) ?? []).some((r) => r.result === null) : false));
  // Operating mode: which surfaces show. Hidden ones stay mounted.
  const operating = useSpectra((s) => s.prefs.operating);
  const alwaysOnTop = useSpectra((s) => s.prefs.alwaysOnTop);
  const surf = surfaces(operating);
  const chosen = useShell((s) => s.workspace);
  // Ambient and Compact are minimal: they always show Live Explorer, without the sidebar.
  const website = bridge.kind === 'web';
  const workspace: Workspace = !website && surf.navigation ? chosen : 'explorer';
  const communication = workspace === 'communication';
  // The new layout: the map stays on screen, and every other workspace is a panel beside it.
  const views = useShell((s) => s.views) && !website && surf.navigation;
  const view = view_of(workspace).id;
  const panelWidth = useViews((s) => s.width_of(view));
  // Without room for both, Replay's controls sit over the map: the map is what it replays on.
  const replayOver = workspace === 'replay' && (!views || workspaceWidth < ONE_AT_A_TIME);
  const panel = views && workspace !== 'explorer' && !replayOver ? panel_pixels(panelWidth, workspaceWidth) : 0;
  const panelFull = panel > 0 && panel >= workspaceWidth;
  // Source Control keeps its draft commit message, review and pending confirmation (and shows
  // the result of a running push or pull) after you leave it: once opened for a repository, its
  // page stays mounted and is only hidden.
  const [keptSourceControl, keep_source_control] = useState<string | null>(null);
  const sourceControlShown = workspace === 'source-control';
  useEffect(() => {
    if (sourceControlShown && repoId) keep_source_control(repoId);
  }, [sourceControlShown, repoId]);
  const sourceControlMounted = !!repoId && (sourceControlShown || keptSourceControl === repoId);
  // In Ambient and Compact the footer "Git" button shows this same page (mounting it on first
  // use), so there is never a second panel with its own draft and confirmation.
  const [gitOverPage, set_git_over_page] = useState(false);
  // Another repository has no kept page to show: the next one starts with it hidden.
  useEffect(() => set_git_over_page(false), [repoId]);
  // High contrast reaches everything on the page, menus and dialogs outside the app frame included.
  const highContrast = useSpectra((s) => s.prefs.highContrast);
  useEffect(() => {
    document.documentElement.classList.toggle('hc', highContrast);
  }, [highContrast]);
  const reducedMotion = useSpectra((s) => s.prefs.reducedMotion);
  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reducedMotion);
  }, [reducedMotion]);
  // Detached panels follow the open repository; the timeline panel's file links land here.
  useEffect(() => {
    if (!repoId) return;
    return connect_panels(repoId, (from, path) => {
      const st = useSpectra.getState();
      const i = from === st.repoId ? st.model?.byPath.get(path) : undefined;
      if (i === undefined) return;
      useShell.getState().go('explorer');
      st.select(i);
      st.focus_node(i);
    });
  }, [repoId]);
  /** Whether a workspace hides the map (in the new layout, only a full-width panel does). */
  const mapHidden = views ? panelFull : workspace !== 'explorer';
  useEffect(() => useViews.setState({ mapHidden }), [mapHidden]);
  const sourceControlVisible = sourceControlShown || (!surf.navigation && gitOverPage && sourceControlMounted);
  const wasOpen = useRef(consoleOpen);
  useEffect(() => {
    // Communication is the agent console at full size: entering it opens the console, and
    // closing the console there returns to Live Explorer instead of leaving an empty page.
    if (communication && wasOpen.current && !consoleOpen) useShell.getState().go('explorer');
    else if (communication && !consoleOpen) set_console(true);
    wasOpen.current = consoleOpen;
  }, [communication, consoleOpen, set_console]);
  // Lines that arrived while a page or the layout hid the console stay unread until it shows again.
  useEffect(() => {
    const agents = useAgents.getState();
    if (agents.shown()) agents.select_session(agents.agent, agents.slot);
  }, [workspace, consoleOpen, operating]);
  useEffect(() => {
    void bridge.set_compact_window(operating === 'compact', alwaysOnTop).catch(() => {});
  }, [operating, alwaysOnTop]);
  const previousOp = useRef(operating);
  useEffect(() => {
    // Entering Focus brings agents and diagnostics forward (once; the user can close them).
    if (operating === 'focus' && previousOp.current !== 'focus') {
      set_console(true);
      set_problems(true);
    }
    previousOp.current = operating;
  }, [operating, set_console, set_problems]);
  const set_panels = useCallback(
    (p: Partial<typeof panels>) => set_prefs({ panels: { ...st().prefs.panels, ...p } }),
    [set_prefs, st],
  );

  // Track the workspace width so columns can be resolved to fit the window.
  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      set_workspace_width(e.target.clientWidth);
      set_workspace_height(e.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [model]);

  const run = useCallback((p: Promise<OpenedRepository | null>) => st().open_repository(p), [st]);

  useEffect(() => {
    void run(bridge.open_initial());
  }, [run]);
  // The welcome screen lists the library; refresh it whenever it is shown.
  useEffect(() => {
    if (!model)
      bridge
        .list_library()
        .then(set_library)
        .catch(() => {});
  }, [model]);

  const open_source = useCallback(
    (index: number) => st().open_source(index, (repoId, path) => bridge.read_source(repoId, path)),
    [st],
  );

  // Clicking a file star opens its source; clicking a folder star explores it.
  const selected = useSpectra((s) => s.selected);
  const camera = useSpectra((s) => s.camera);
  // Anything that moves the camera (search, breadcrumbs, agent file links, Back and Forward,
  // Repository overview) shows Live Explorer, so the view never moves unseen under a page or
  // Communication.
  // In Ambient and Compact the Git page covers the scene, so a camera move dismisses it.
  useEffect(() => {
    if (!camera || (camera.kind === 'focus' && camera.quiet)) return;
    if (!surfaces(st().prefs.operating).navigation) {
      set_git_over_page(false);
      return;
    }
    const shell = useShell.getState();
    if (shell.workspace === 'explorer') return;
    // In the new layout the map is beside the panel: a folder moves it there. A file opens, which Explorer shows.
    const folder = camera.kind === 'overview' || st().model?.nodes[camera.index]?.kind !== 'file';
    if (map_beside() && folder) return;
    shell.go('explorer');
  }, [camera, st]);
  useEffect(() => {
    if (!model || selected === null || camera?.kind !== 'focus' || camera.quiet) return;
    // Ambient and Compact hide source panels: a file is only shown in space there.
    if (!surfaces(st().prefs.operating).source) return;
    const { kind, path } = model.nodes[selected];
    // One that is on screen stays as it is: whoever moved the camera may have opened it to show what changed.
    if (kind === 'file' && camera.index === selected && st().source?.path !== path) void open_source(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.seq]);

  // The search box's keys (ui/palette.ts) work everywhere, except Ctrl+K inside the code editor,
  // where it starts the editor's own chords.
  const palette = usePalette((s) => s.scope !== null);
  useEffect(() => {
    const on_key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target?.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor');
      const scope = palette_shortcut(e, typing);
      // Without an open repository there is nothing to run (and it must not open later on its own).
      if (!scope || !st().model) return;
      if (e.key.toLowerCase() === 'k' && target?.closest?.('.monaco-editor')) return;
      // The setup guide and the list of shortcuts are modal: the search waits until they are closed. An open menu keeps "/".
      if (document.querySelector('.ob, .kbd-ref') || (e.key === '/' && document.querySelector('.ctx'))) return;
      e.preventDefault();
      e.stopPropagation();
      const { scope: open, show } = usePalette.getState();
      show(open === scope ? null : scope);
    };
    window.addEventListener('keydown', on_key, true);
    return () => window.removeEventListener('keydown', on_key, true);
  }, [st]);
  useEffect(() => {
    if (!model) usePalette.getState().show(null);
  }, [model]);

  // Keyboard shortcuts (ui/shortcuts.ts lists them all; ? or Ctrl+/ shows the list).
  useEffect(() => {
    const on_key = (e: KeyboardEvent) => {
      // Modal surfaces keep their keys: the palette, the setup guide and an open menu.
      if (e.defaultPrevented || document.querySelector('.palette, .ob, .ctx')) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target?.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor');
      const command = command_for(e, typing);
      if (!command) return;
      const s = st();
      const surf = surfaces(s.prefs.operating);
      let handled = true;
      if (command === 'shortcuts') useShortcutsDialog.getState().set(true);
      else if (command === 'settings') set_settings_open((o) => !o);
      else if (!s.model) handled = false;
      else if (command === 'console' && !website) toggle_console();
      else if (command === 'problems') show_problems(
          // Open but covered counts as closed: the key shows it.
          !useDiagnostics.getState().panelOpen || (surf.navigation && useViews.getState().mapHidden),
        );
      else if (command === 'sidebar' && surf.navigation)
        useShell.getState().set_collapsed(!useShell.getState().collapsed);
      else if (command === 'emergency') {
        // Focus only: Stop all agents acts at once, so a stray chord must not press it.
        const stop = [...document.querySelectorAll<HTMLButtonElement>('.emergency__stop')].find(
          (b) => b.offsetParent !== null,
        );
        if (stop) {
          // Marked while it holds the focus this shortcut gave it.
          stop.classList.add('is-summoned');
          stop.addEventListener('blur', () => stop.classList.remove('is-summoned'), { once: true });
          stop.focus();
        } else handled = false;
      } else if (command === 'menu') {
        // The focused item's own menu (elements that have one carry data-ctx), else the selected star's.
        const focused = document.activeElement?.closest?.('[data-ctx]');
        if (focused) {
          focused.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }),
          );
        } else if (s.selected !== null && s.model) {
          const box = document.querySelector('.stage__view')?.getBoundingClientRect();
          const n = s.model.nodes[s.selected];
          useContextMenu
            .getState()
            .open(
              (box?.left ?? 0) + (box?.width ?? 0) / 2,
              (box?.top ?? 0) + (box?.height ?? 0) / 2,
              n.path || n.name,
              node_menu(s.selected),
            );
        } else handled = false;
      } else if (command.startsWith('workspace-') && surf.navigation && !website && useShell.getState().views) {
        const v = NUMBERED[Number(command.slice('workspace-'.length)) - 1];
        if (v) useViews.getState().open(v);
        else handled = false;
      } else if (command.startsWith('workspace-') && surf.navigation) {
        const items = WORKSPACE_ITEMS.filter((w) => !PLANNED.has(w.id));
        const w = items[Number(command.slice('workspace-'.length)) - 1];
        if (w) useShell.getState().go(w.id);
        else handled = false;
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', on_key);
    return () => window.removeEventListener('keydown', on_key);
  }, [st, website]);

  // Global keyboard navigation.
  useEffect(() => {
    const on_key = (e: KeyboardEvent) => {
      const s = st();
      if (!s.model || document.querySelector('.palette')) return;
      const shell = useShell.getState();
      const elsewhere = surfaces(s.prefs.operating).navigation && shell.workspace !== 'explorer';
      const target = e.target as HTMLElement | null;
      // Beside a panel the map keeps its keys, unless the focus is on something of the panel's or the frame's.
      const onMap = !useViews.getState().mapHidden && (target === document.body || !!target?.closest?.('.workspace__explorer'));
      const away = elsewhere && !(shell.views && onMap);
      // F8 works everywhere: it returns to Live Explorer with Problems open, then steps.
      if (e.key === 'F8') {
        e.preventDefault();
        if (elsewhere && useViews.getState().mapHidden) shell.go('explorer');
        useDiagnostics.getState().set_panel(true);
        return useDiagnostics.getState().step(e.shiftKey ? -1 : 1);
      }
      // Its panel opens over any view.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f')
        return (e.preventDefault(), useFind.getState().set_open(true));
      // Scene keys only act on Live Explorer, never on a workspace drawn over it.
      if (away) return;
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select, .monaco-editor');
      if (e.altKey && e.key === 'ArrowLeft') return (e.preventDefault(), s.back());
      if (e.altKey && e.key === 'ArrowRight') return (e.preventDefault(), s.forward());
      if (typing) return;
      const m = s.model;
      const cur = s.selected ?? s.focus;
      switch (e.key) {
        case 'Home':
          e.preventDefault();
          s.overview();
          break;
        case 'Escape':
          // Beside a panel the open file is out of sight: leave it.
          if (s.source && !elsewhere) s.set_source(null);
          else s.select(null);
          break;
        case 'Backspace': {
          const p = m.nodes[s.focus].parent;
          if (p !== null) s.focus_node(p);
          break;
        }
        case 'Enter':
          // A focused button or link takes Enter itself. Beside a panel the focus must be on the map:
          // it falls back to the page when a pressed button goes away, and Enter must not leave then.
          if (elsewhere && target === document.body) break;
          if (s.selected !== null && !target?.closest?.('button, a, summary, [role="button"]')) {
            if (m.nodes[s.selected].kind === 'file') {
              if (elsewhere) shell.go('explorer');
              void open_source(s.selected);
            } else s.focus_node(s.selected);
          }
          break;
        case '[':
        case ']': {
          const parent = m.nodes[cur].parent;
          if (parent === null) break;
          const sib = m.nodes[parent].children;
          const k = sib.indexOf(cur);
          const next = sib[(k + (e.key === ']' ? 1 : sib.length - 1)) % sib.length];
          s.select(next);
          s.hover(next);
          break;
        }
        case 'f':
          if (s.selected !== null) s.focus_node(s.selected);
          break;
      }
    };
    window.addEventListener('keydown', on_key);
    return () => window.removeEventListener('keydown', on_key);
  }, [st, open_source]);

  const onboarding = bridge.kind !== 'web' && (
    <Onboarding on_open_repository={() => void run(bridge.pick_repository())} />
  );
  if (!model) {
    return (
      <>
        <Welcome
          on_open={() => void run(bridge.pick_repository())}
          error={error}
          library={library}
          on_choose={(key) => void run(bridge.open_library(key))}
        />
        {onboarding}
      </>
    );
  }

  const { stats } = model.scene;
  // Each open file gets the preferred source width; the resolver shrinks them together if needed.
  const sourcePanels = beside.length + (source ? 1 : 0);
  const columns = resolve_columns(
    panelFull ? workspaceWidth : workspaceWidth - panel,
    {
      ...panels,
      inspectorCollapsed:
        panels.inspectorCollapsed || !surf.inspector || communication || workspace === 'replay' || panel > 0,
      sourceWidth: panels.sourceWidth * source_columns(sourcePanels),
    },
    sourcePanels > 0 && surf.source && !communication && panel === 0 && !(views && workspace === 'replay'),
  );
  const showSource = sourcePanels > 0 && columns.source > 0;
  // Docked stage panels take room from the 3D view; floating ones sit over it. Communication
  // keeps the console filling the view, and layouts without overlays show neither.
  const docking = surf.overlays && !communication;
  const consoleDock: Dock = docking && consoleOpen && !views ? panels.consoleDock : 'float';
  // Replay shows the past: a composer over it would send into the present. The console keeps its
  // place and what was typed, takes no room and is not shown.
  const consoleHidden = workspace === 'replay';
  // In the new layout Problems is a drawer under the map, whichever view is open.
  const problemsDock: Dock =
    surf.overlays && problemsOpen && (views || !communication)
      ? views && panels.problemsDock === 'float'
        ? 'bottom'
        : panels.problemsDock
      : 'float';
  const docks = dock_sizes(columns.stage, workspaceHeight, panels, [consoleHidden ? 'float' : consoleDock, problemsDock]);
  const agent_console = (dock: Dock) =>
    !website && !views &&
    consoleDock === dock && (
      <ErrorBoundary region="agent console" on_close={() => set_console(false)}>
        <AgentConsole docked={dock !== 'float'} dockable={docking} hidden={consoleHidden} />
      </ErrorBoundary>
    );
  const problems_panel = (dock: Dock) =>
    problemsDock === dock && (
      <ErrorBoundary region="problems" on_close={() => set_problems(false)}>
        <Problems docked={dock !== 'float'} />
      </ErrorBoundary>
    );
  const side_dock = (dock: 'left' | 'right') =>
    (docks[dock] > 0 || (consoleHidden && consoleDock === dock)) && (
      <div
        className={`dock dock--${dock}`}
        style={docks[dock] > 0 ? { width: docks[dock] } : { display: 'none' }}
        aria-label={`${dock} dock`}
        role="region"
      >
        {agent_console(dock)}
        {problems_panel(dock)}
      </div>
    );
  const side_splitter = (dock: 'left' | 'right') =>
    docks[dock] > 0 && (
      <Splitter
        label={`Resize ${dock} dock`}
        panel={dock === 'left' ? 'before' : 'after'}
        value={docks[dock]}
        min={LIMITS.dockMin}
        max={Math.max(LIMITS.dockMin, columns.stage - LIMITS.stageMin)}
        on_change={(w) => set_panels({ sideDock: w })}
      />
    );
  const inspectorLeft = panels.inspectorSide === 'left';
  const inspectorHidden = columns.inspector === 0;
  const toggle_inspector = () => {
    if (columns.inspectorAutoHidden) set_inspector_overlay((v) => !v);
    else {
      set_inspector_overlay(false);
      set_panels({ inspectorCollapsed: !panels.inspectorCollapsed });
    }
  };
  const inspector = (
    <ErrorBoundary region="inspector" resetKey={repoId}>
      <Inspector on_open_source={(index) => void open_source(index)} />
    </ErrorBoundary>
  );
  const covered = views ? panelFull : (is_page(workspace) && !sourceControlShown) || sourceControlVisible;
  // Replay plays on the map itself, so there the map is shown.
  const listShown = mapList && surf.navigation && workspace !== 'replay';
  const panelStyle = views && !panelFull ? { left: 'auto', width: panel } : undefined;
  const pageClass = `ws-page${views ? ' ws-page--panel' : ''}`;
  const page =
    is_page(workspace) && !sourceControlShown ? (
      <div className={pageClass} style={panelStyle}>
        <ErrorBoundary region={workspace} resetKey={`${repoId}/${workspace}`}>
          {workspace === 'overview' && <Overview />}
          {workspace === 'mission' && <MissionPage />}
          {workspace === 'guardian' && <GuardianPage />}
          {workspace === 'agents' && <ConnectionsPage />}
          {workspace === 'timeline' && <TimelinePage />}
          {workspace === 'past-conversations' && <PastConversationsPage />}
          {workspace === 'file-history' && <FileHistoryPage />}
          {workspace === 'decisions' && <DecisionsPage />}
          {workspace === 'notifications' && <NotificationCenter />}
          {workspace === 'genesis' && (
            <Suspense fallback={<p className="page__lead">Loading Editor Genesis…</p>}>
              <GenesisPage />
            </Suspense>
          )}
          {PLANNED.has(workspace) && <PlannedPage workspace={workspace} />}
        </ErrorBoundary>
      </div>
    ) : null;
  const sourceControlPage = sourceControlMounted ? (
    <div className={pageClass} style={sourceControlVisible ? panelStyle : { display: 'none' }}>
      <ErrorBoundary region="source-control" resetKey={repoId}>
        <SourceControlPage />
      </ErrorBoundary>
    </div>
  ) : null;
  // Conversations stay mounted behind the other views, with what was typed.
  const conversations = views && consoleOpen && (
    <div className={`${pageClass} ws-page--console`} style={communication ? panelStyle : { display: 'none' }}>
      <ErrorBoundary region="agent console" on_close={() => set_console(false)}>
        <AgentConsole docked hidden={!communication} />
      </ErrorBoundary>
    </div>
  );
  const settings_button = () => set_settings_open((o) => !o);
  return (
    <div className={`shell${views ? ' shell--views' : ''}${surf.navigation ? '' : ' shell--bare'}${st().prefs.highContrast ? ' app--hc' : ''}`}>
      {views ? (
        <Rail on_settings={settings_button} settingsOpen={settingsOpen} />
      ) : (
        surf.navigation && <Sidebar on_settings={settings_button} settingsOpen={settingsOpen} />
      )}
      <div className={`app app--op-${operating} ${views ? 'app--views' : `app--ws-${workspace}`}${st().prefs.highContrast ? ' app--hc' : ''}`}>
        {views ? (
          <TitleBar on_open_repository={(p) => void run(p)} />
        ) : (
          <TopBar
            tools={surf.topbarTools}
            on_open_repository={(p) => void run(p)}
            inspectorOpen={!inspectorHidden || inspectorOverlay}
            on_toggle_inspector={toggle_inspector}
            on_commands={() => usePalette.getState().show('all')}
          />
        )}
        <RiskPanel />
        <GuardianBanner repoId={repoId} />
        {views && (
          <ViewBar
            on_commands={() => usePalette.getState().show('all')}
            inspectorOpen={!inspectorHidden || inspectorOverlay}
            on_toggle_inspector={toggle_inspector}
            sizable={workspaceWidth >= ONE_AT_A_TIME}
          />
        )}
        <main
          ref={workspaceRef}
          className={`workspace${views && workspace === 'replay' ? ' workspace--past' : ''}`}
          style={{
            gridTemplateColumns: grid_template(columns, panels.inspectorSide),
            paddingRight: panelFull ? 0 : panel,
          }}
        >
          {/* Live Explorer stays mounted under a page; covered, it leaves the tab order and ignores input. */}
          <div className="workspace__explorer" inert={covered}>
            {/* Pages have their own heading; the spatial workspaces get one for screen readers. */}
            {!covered && !views && (
              <h1 className="visually-hidden">
                {WORKSPACE_ITEMS.find((w) => w.id === workspace)?.label ?? 'Live Explorer'}
              </h1>
            )}
            {columns.inspector > 0 && inspectorLeft && (
              <>
                {inspector}
                <Splitter
                  label="Resize inspector"
                  panel="before"
                  value={columns.inspector}
                  min={LIMITS.inspectorMin}
                  max={LIMITS.inspectorMax}
                  on_change={(w) => set_panels({ inspectorWidth: w })}
                />
              </>
            )}
            <div
              className={`stage${surf.overlays ? '' : ' stage--bare'}${consoleDock === 'float' && problemsDock === 'float' && consoleOpen && !consoleHidden && problemsOpen ? ' stage--both' : ''}`}
            >
              <div className="stage__row">
                {side_dock('left')}
                {side_splitter('left')}
                <div className={`stage__view${listShown ? ' stage__view--list' : ''}`}>
                  <ErrorBoundary
                    region="3D view"
                    resetKey={repoId}
                    instead={surf.navigation ? { label: 'Show the list', run: () => useViews.getState().set_list(true) } : undefined}
                  >
                    <Viewport key={repoId} model={model} on_fps={set_fps} paused={covered || listShown} />
                  </ErrorBoundary>
                  {listShown && <MapList key={repoId} model={model} />}
                  <div className="mapnotes">
                    <FilterNote model={model} />
                    <ProtectionNote model={model} onMap />
                  </div>
                  {loading && <div className="stage__loading">Indexing…</div>}
                  {error && (
                    <p className="error stage__error" role="alert">
                      {error}
                    </p>
                  )}
                  {agent_console('float')}
                  {problems_panel('float')}
                  {surf.ticker && <Ticker />}
                  {replayOver && (
                    <ErrorBoundary region="replay" resetKey={repoId}>
                      <ReplayDock />
                    </ErrorBoundary>
                  )}
                </div>
                {side_splitter('right')}
                {side_dock('right')}
              </div>
              {(docks.bottom > 0 || (consoleHidden && consoleDock === 'bottom')) && (
                <>
                  {docks.bottom > 0 && (
                    <Splitter
                      label="Resize bottom dock"
                      panel="below"
                      value={docks.bottom}
                      min={LIMITS.bottomDockMin}
                      max={Math.max(LIMITS.bottomDockMin, workspaceHeight - LIMITS.stageMinHeight)}
                      on_change={(h) => set_panels({ bottomDock: h })}
                    />
                  )}
                  <div
                    className="dock dock--bottom"
                    style={docks.bottom > 0 ? { height: docks.bottom } : { display: 'none' }}
                    aria-label="bottom dock"
                    role="region"
                  >
                    {agent_console('bottom')}
                    {problems_panel('bottom')}
                  </div>
                </>
              )}
            </div>
            {sourcePanels > 0 && (
              <>
                {showSource && (
                  <Splitter
                    label="Resize source panel"
                    value={columns.source}
                    min={LIMITS.sourceMin}
                    max={Math.max(LIMITS.sourceMin, workspaceWidth - LIMITS.stageMin - columns.inspector)}
                    on_change={(w) => set_panels({ sourceWidth: Math.round(w / source_columns(sourcePanels)) })}
                  />
                )}
                {/* Kept mounted while hidden (other operating modes), so unsaved edits survive. */}
                <div className="source-col" style={showSource ? undefined : { display: 'none' }}>
                  <ErrorBoundary region="source view" resetKey={source?.path} on_close={() => st().set_source(null)}>
                    <Suspense fallback={<div className="source" />}>
                      <SourcePanel />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              </>
            )}
            {columns.inspector > 0 && !inspectorLeft && (
              <>
                <Splitter
                  label="Resize inspector"
                  value={columns.inspector}
                  min={LIMITS.inspectorMin}
                  max={LIMITS.inspectorMax}
                  on_change={(w) => set_panels({ inspectorWidth: w })}
                />
                {inspector}
              </>
            )}
            {inspectorHidden && inspectorOverlay && surf.topbarTools && (!views || workspace === 'explorer') && (
              <div className={`inspector-overlay${inspectorLeft ? ' inspector-overlay--left' : ''}`}>{inspector}</div>
            )}
          </div>
          {page}
          {views && workspace === 'replay' && !replayOver && (
            <div className={pageClass} style={panelStyle}>
              <ErrorBoundary region="replay" resetKey={repoId}>
                <ReplayDock />
              </ErrorBoundary>
            </div>
          )}
          {sourceControlPage}
          {conversations}
        </main>
        <footer className="statusbar" aria-label="Status">
          {bridge.canRunAgents && !surf.navigation && <EmergencyStop />}
          {views && <LiveState />}
          {surf.statusDetails && (
            <>
              <span className="statusbar__minor">
                {stats.dirs} folders · {stats.files} files · depth {stats.maxDepth}
                {stats.truncated && ' · truncated'}
              </span>
              {views && <ChangesButton count={stats.changed} />}
              {!views && stats.changed > 0 && <span className="status-amber">{stats.changed} uncommitted</span>}
              {watch === 'failed' && (
                <span
                  className="status-amber"
                  title="The operating system refused to watch this folder. Git actions still refresh the view."
                >
                  changes not watched
                </span>
              )}
              {!surf.navigation && (
                <span className="muted statusbar__minor">
                  index {stats.indexMs.toFixed(0)} ms · layout {stats.layoutMs.toFixed(0)} ms
                </span>
              )}
              <span className="muted statusbar__minor" aria-live="off">
                {fps && !listShown ? `${fps.toFixed(0)} fps` : ''}
              </span>
            </>
          )}
          <span className="spacer" />
          <button
            className={`btn btn--ghost problems-toggle${checking ? ' is-live' : ''}`}
            onClick={() => {
              // Problems shows over Live Explorer only (pages and Communication cover it).
              show_problems(mapHidden || !problemsOpen);
            }}
            aria-expanded={problemsOpen}
            title="Problems and checks (F8 next problem)"
          >
            <span className="problems-toggle__e">● {problemCounts.split('/')[0]}</span>
            <span className="problems-toggle__w">▲ {problemCounts.split('/')[1]}</span>
            {checking ? ' · checking' : ''}
          </button>
          {/* In the new layout the search box leads here. */}
          {repoId && <FindInFiles button={!views} />}
          {bridge.kind === 'tauri' && repoId && !surf.navigation && (
            <button
              className="btn btn--ghost"
              aria-expanded={sourceControlVisible}
              onClick={() => {
                // One Source Control per repository: its draft, review and confirmation
                // stay when the layout changes, whichever layout it was opened in.
                keep_source_control(repoId);
                set_git_over_page((v) => !v);
              }}
            >
              Git
            </button>
          )}
          {/* The new layout has these in its title bar (Attention, agents) and its View menu. */}
          {!views && (bridge.canRunAgents || bridge.canRunChecks) && <Notifications />}
          {!website && !views && <button
            className={`btn btn--ghost agents-toggle${runningAgents ? ' is-live' : ''}`}
            onClick={toggle_console}
            aria-expanded={consoleOpen && !(surf.navigation && hides_console(workspace))}
          >
            Agents{unread ? ` · ${unread} unread` : ''}
            {runningAgents ? ` · ${runningAgents} working` : ''}
          </button>}
          {!views && surf.statusDetails && <ModeSwitch />}
          {views ? <ViewMenu /> : <OperatingSwitch />}
          {/* The sidebar shows the runtime and Settings; minimal modes keep them here. */}
          {!surf.navigation && (
            <button className="btn btn--ghost" onClick={() => set_settings_open((o) => !o)} aria-expanded={settingsOpen}>
              View
            </button>
          )}
        </footer>
        {settingsOpen && <Settings sheet={views} on_close={() => set_settings_open(false)} />}
        {palette && <CommandPalette open_file={(index) => void open_source(index)} />}
        <ContextMenu />
        <PanelNotice />
        <ShortcutsDialog />
        {onboarding}
      </div>
    </div>
  );
}
