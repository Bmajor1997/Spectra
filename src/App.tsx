import { connectObserved } from './state/observed';
import { connectGenesis, useGenesis } from './state/genesis';
import { sourceColumns } from './ui/layout';
import { EmergencyStop } from './ui/Relay';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { bridge, type LibraryItem, type OpenedRepository } from './bridge';
import { Viewport } from './render/Viewport';
import { useSpectra } from './state/store';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { dockSizes, gridTemplate, LIMITS, resolveColumns, type Dock } from './ui/layout';
import { Splitter } from './ui/Splitter';
import { Inspector } from './ui/Inspector';
import { connectAgentEvents, useAgents } from './state/agents';
import { connectHistory, useHistory } from './state/history';
import { connectWatcher, useWatch } from './state/watch';
import { connectNotifications } from './state/notifications';
import { NotificationCenter } from './ui/NotificationCenter';
import { connectUnsavedReport } from './state/unsavedReport';
import { connectGuardianActivity } from './guardian/alerts';
import { AgentConsole } from './ui/AgentConsole';
import { Problems } from './ui/Problems';
import { connectDiagnostics, useDiagnostics } from './state/diagnostics';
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
import { FilterNote } from './ui/MapFilter';
import { MapList } from './ui/MapList';
import { useGuardianSnapshot } from './state/guardian';
import { useExchangeFeed } from './state/lens';
import { useRiskReader } from './state/risks';
import { RiskPanel } from './ui/Risks';
import { DecisionsPage, FileHistoryPage, PastConversationsPage } from './ui/HistoryPages';
import { ReplayDock } from './ui/ReplayWorkspace';
import { ConnectionsPage, GuardianPage, MissionPage, Overview, PlannedPage, SourceControlPage } from './ui/Workspaces';
import { PLANNED, hidesConsole, isPage, useShell, type Workspace } from './state/shell';
import { Notifications } from './ui/Notifications';
import { Onboarding, SetupGuideButton } from './ui/Onboarding';
import { CommandPalette } from './ui/CommandPalette';
import { paletteShortcut, usePalette } from './ui/palette';
import { ContextMenu, useContextMenu } from './ui/ContextMenu';
import { nodeMenu } from './ui/menus';
import { commandFor } from './ui/shortcuts';
import { ShortcutsDialog, useShortcutsDialog } from './ui/ShortcutsDialog';
import { WORKSPACE_ITEMS } from './ui/Sidebar';
import { ChangesButton, LiveState, Rail, TitleBar, ViewBar, ViewMenu } from './ui/ViewShell';
import { NUMBERED, ONE_AT_A_TIME, mapBeside, panelPixels, showProblems, useViews, viewOf } from './state/views';
import { PanelNotice } from './ui/Detached';
import { connectPanels } from './state/panels';

const SourcePanel = lazy(() => import('./ui/SourcePanel'));
const GenesisPage = lazy(() => import('./ui/Genesis'));
import { FindInFiles } from './ui/FindInFiles';
import { useFind } from './state/search';

function Welcome({
  onOpen,
  error,
  library,
  onChoose,
}: {
  onOpen: () => void;
  error: string | null;
  library: LibraryItem[];
  onChoose: (key: string) => void;
}) {
  return (
    <main className="welcome">
      <Emblem size={72} />
      <h1 className="welcome__word">SPECTRA</h1>
      <p className="welcome__tag">Intelligence in motion.</p>
      <p className="welcome__position">Your AI development command center.</p>
      <p className="welcome__support">Communicate. Collaborate. Observe. Control.</p>
      {bridge.canPick && (
        <button className="btn btn--primary" onClick={onOpen}>
          Open repository…
        </button>
      )}
      <SetupGuideButton />
      {library.length > 0 && (
        <>
          <h2 className="welcome__heading">Recent repositories</h2>
          <ul className="welcome__list">
            {library.map((c) => (
              <li key={c.key}>
                <button
                  className="btn welcome__repo"
                  disabled={!c.available}
                  onClick={() => onChoose(c.key)}
                  title={c.path}
                >
                  {c.favorite && <span aria-label="favorite">★ </span>}
                  {c.name}
                  <span className="mono welcome__path">{c.available ? c.path : 'folder not found'}</span>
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
function toggleConsole() {
  const agents = useAgents.getState();
  const shell = useShell.getState();
  const away = surfaces(useSpectra.getState().prefs.operating).navigation && hidesConsole(shell.workspace);
  if (away) shell.go(shell.views ? 'communication' : 'explorer');
  agents.setConsole(away || !agents.consoleOpen);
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
  const [fps, setFps] = useState(0);
  const mapList = useViews((s) => s.list);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const panels = useSpectra((s) => s.prefs.panels);
  const setPrefs = useSpectra((s) => s.setPrefs);
  const workspaceRef = useRef<HTMLElement>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(() => window.innerWidth);
  const [workspaceHeight, setWorkspaceHeight] = useState(() => window.innerHeight);
  const [inspectorOverlay, setInspectorOverlay] = useState(false);
  const unread = useAgents((s) => s.unread.size);
  const consoleOpen = useAgents((s) => s.consoleOpen);
  const setConsole = useAgents((s) => s.setConsole);
  const runningAgents = useAgents(
    (s) => (
      s.version,
      repoId
        ? [...s.conversations].reduce((n, [k, c]) => n + (k.startsWith(repoId + '/') ? c.running().length : 0), 0)
        : 0
    ),
  );

  // Agent run events (desktop only) drive the transcript, activity and the agents' cores.
  useEffect(() => connectAgentEvents(), []);
  // Sessions started outside Spectra, through hooks the developer installed (observation only).
  useEffect(() => connectObserved(), []);
  // Transcripts are kept on this device (desktop only, can be turned off in the console).
  useEffect(
    () =>
      connectHistory(
        (changed) => useAgents.subscribe((s, p) => s.version !== p.version && changed()),
        () => useAgents.getState().conversations,
      ),
    [],
  );
  // Editor Genesis: the repository on screen is walked for created, changed, renamed and deleted files.
  useEffect(() => connectGenesis(), []);
  useEffect(() => {
    if (repoId) void useGenesis.getState().watch(repoId);
    if (repoId) useHistory.getState().load(repoId).catch(() => {});
  }, [repoId]);
  // Check results and git conflicts drive the problems list and star states.
  useEffect(() => connectDiagnostics(), []);
  // Files changed on disk rescan the open repository (desktop only).
  useEffect(() => connectWatcher(), []);
  const watch = useWatch((s) => s.state);
  // Finished runs and checks become in-app notifications (desktop only).
  useEffect(() => connectNotifications(), []);
  useEffect(() => connectGuardianActivity(), []);
  // Quitting, closing or updating asks before unsaved editor edits are lost.
  useEffect(() => connectUnsavedReport(), []);
  const problemsOpen = useDiagnostics((s) => s.panelOpen);
  const setProblems = useDiagnostics((s) => s.setPanel);
  const problemCounts = useDiagnostics((s) => {
    const list = s.forRepo(repoId);
    return `${list.filter((p) => p.severity === 'error').length}/${list.filter((p) => p.severity === 'warning').length}`;
  });
  const checking = useDiagnostics((s) => (repoId ? (s.runs.get(repoId) ?? []).some((r) => r.result === null) : false));
  // Operating mode: which surfaces show. Hidden ones stay mounted.
  const operating = useSpectra((s) => s.prefs.operating);
  const alwaysOnTop = useSpectra((s) => s.prefs.alwaysOnTop);
  const surf = surfaces(operating);
  const chosen = useShell((s) => s.workspace);
  // Ambient and Compact are minimal: they always show Live Explorer, without the sidebar.
  const workspace: Workspace = surf.navigation ? chosen : 'explorer';
  const communication = workspace === 'communication';
  // The new layout: the map stays on screen, and every other workspace is a panel beside it.
  const views = useShell((s) => s.views) && surf.navigation;
  const view = viewOf(workspace).id;
  const panelWidth = useViews((s) => s.widths[view]) ?? useViews.getState().widthOf(view);
  // Without room for both, Replay's controls sit over the map: the map is what it replays on.
  const replayOver = workspace === 'replay' && (!views || workspaceWidth < ONE_AT_A_TIME);
  const panel = views && workspace !== 'explorer' && !replayOver ? panelPixels(panelWidth, workspaceWidth) : 0;
  const panelFull = panel > 0 && panel >= workspaceWidth;
  // Source Control keeps its draft commit message, review and pending confirmation (and shows
  // the result of a running push or pull) after you leave it: once opened for a repository, its
  // page stays mounted and is only hidden.
  const [keptSourceControl, keepSourceControl] = useState<string | null>(null);
  const sourceControlShown = workspace === 'source-control';
  useEffect(() => {
    if (sourceControlShown && repoId) keepSourceControl(repoId);
  }, [sourceControlShown, repoId]);
  const sourceControlMounted = !!repoId && (sourceControlShown || keptSourceControl === repoId);
  // In Ambient and Compact the footer "Git" button shows this same page (mounting it on first
  // use), so there is never a second panel with its own draft and confirmation.
  const [gitOverPage, setGitOverPage] = useState(false);
  // Another repository has no kept page to show: the next one starts with it hidden.
  useEffect(() => setGitOverPage(false), [repoId]);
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
    return connectPanels(repoId, (from, path) => {
      const st = useSpectra.getState();
      const i = from === st.repoId ? st.model?.byPath.get(path) : undefined;
      if (i === undefined) return;
      useShell.getState().go('explorer');
      st.select(i);
      st.focusNode(i);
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
    else if (communication && !consoleOpen) setConsole(true);
    wasOpen.current = consoleOpen;
  }, [communication, consoleOpen, setConsole]);
  // Lines that arrived while a page or the layout hid the console stay unread until it shows again.
  useEffect(() => {
    const agents = useAgents.getState();
    if (agents.shown()) agents.selectSession(agents.agent, agents.slot);
  }, [workspace, consoleOpen, operating]);
  useEffect(() => {
    void bridge.setCompactWindow(operating === 'compact', alwaysOnTop).catch(() => {});
  }, [operating, alwaysOnTop]);
  const previousOp = useRef(operating);
  useEffect(() => {
    // Entering Focus brings agents and diagnostics forward (once; the user can close them).
    if (operating === 'focus' && previousOp.current !== 'focus') {
      setConsole(true);
      setProblems(true);
    }
    previousOp.current = operating;
  }, [operating, setConsole, setProblems]);
  const setPanels = useCallback(
    (p: Partial<typeof panels>) => setPrefs({ panels: { ...st().prefs.panels, ...p } }),
    [setPrefs, st],
  );

  // Track the workspace width so columns can be resolved to fit the window.
  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      setWorkspaceWidth(e.target.clientWidth);
      setWorkspaceHeight(e.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [model]);

  const run = useCallback((p: Promise<OpenedRepository | null>) => st().openRepository(p), [st]);

  useEffect(() => {
    void run(bridge.openInitial());
  }, [run]);
  // The welcome screen lists the library; refresh it whenever it is shown.
  useEffect(() => {
    if (!model)
      bridge
        .listLibrary()
        .then(setLibrary)
        .catch(() => {});
  }, [model]);

  const openSource = useCallback(
    (index: number) => st().openSource(index, (repoId, path) => bridge.readSource(repoId, path)),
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
      setGitOverPage(false);
      return;
    }
    const shell = useShell.getState();
    if (shell.workspace === 'explorer') return;
    // In the new layout the map is beside the panel: a folder moves it there. A file opens, which Explorer shows.
    const folder = camera.kind === 'overview' || st().model?.nodes[camera.index]?.kind !== 'file';
    if (mapBeside() && folder) return;
    shell.go('explorer');
  }, [camera, st]);
  useEffect(() => {
    if (!model || selected === null || camera?.kind !== 'focus' || camera.quiet) return;
    // Ambient and Compact hide source panels: a file is only shown in space there.
    if (!surfaces(st().prefs.operating).source) return;
    const { kind, path } = model.nodes[selected];
    // One that is on screen stays as it is: whoever moved the camera may have opened it to show what changed.
    if (kind === 'file' && camera.index === selected && st().source?.path !== path) void openSource(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.seq]);

  // The search box's keys (ui/palette.ts) work everywhere, except Ctrl+K inside the code editor,
  // where it starts the editor's own chords.
  const palette = usePalette((s) => s.scope !== null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target?.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor');
      const scope = paletteShortcut(e, typing);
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
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [st]);
  useEffect(() => {
    if (!model) usePalette.getState().show(null);
  }, [model]);

  // Keyboard shortcuts (ui/shortcuts.ts lists them all; ? or Ctrl+/ shows the list).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Modal surfaces keep their keys: the palette, the setup guide and an open menu.
      if (e.defaultPrevented || document.querySelector('.palette, .ob, .ctx')) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target?.closest?.('input, textarea, select, [contenteditable="true"], .monaco-editor');
      const command = commandFor(e, typing);
      if (!command) return;
      const s = st();
      const surf = surfaces(s.prefs.operating);
      let handled = true;
      if (command === 'shortcuts') useShortcutsDialog.getState().set(true);
      else if (command === 'settings') setSettingsOpen((o) => !o);
      else if (!s.model) handled = false;
      else if (command === 'console') toggleConsole();
      else if (command === 'problems') showProblems(
          // Open but covered counts as closed: the key shows it.
          !useDiagnostics.getState().panelOpen || (surf.navigation && useViews.getState().mapHidden),
        );
      else if (command === 'sidebar' && surf.navigation)
        useShell.getState().setCollapsed(!useShell.getState().collapsed);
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
              nodeMenu(s.selected),
            );
        } else handled = false;
      } else if (command.startsWith('workspace-') && surf.navigation && useShell.getState().views) {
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
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [st]);

  // Global keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
        useDiagnostics.getState().setPanel(true);
        return useDiagnostics.getState().step(e.shiftKey ? -1 : 1);
      }
      // Its panel opens over any view.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f')
        return (e.preventDefault(), useFind.getState().setOpen(true));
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
          if (s.source && !elsewhere) s.setSource(null);
          else s.select(null);
          break;
        case 'Backspace': {
          const p = m.nodes[s.focus].parent;
          if (p !== null) s.focusNode(p);
          break;
        }
        case 'Enter':
          // A focused button or link takes Enter itself. Beside a panel the focus must be on the map:
          // it falls back to the page when a pressed button goes away, and Enter must not leave then.
          if (elsewhere && target === document.body) break;
          if (s.selected !== null && !target?.closest?.('button, a, summary, [role="button"]')) {
            if (m.nodes[s.selected].kind === 'file') {
              if (elsewhere) shell.go('explorer');
              void openSource(s.selected);
            } else s.focusNode(s.selected);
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
          if (s.selected !== null) s.focusNode(s.selected);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [st, openSource]);

  const onboarding = <Onboarding onOpenRepository={() => void run(bridge.pickRepository())} />;
  if (!model) {
    return (
      <>
        <Welcome
          onOpen={() => void run(bridge.pickRepository())}
          error={error}
          library={library}
          onChoose={(key) => void run(bridge.openLibrary(key))}
        />
        {onboarding}
      </>
    );
  }

  const { stats } = model.scene;
  // Each open file gets the preferred source width; the resolver shrinks them together if needed.
  const sourcePanels = beside.length + (source ? 1 : 0);
  const columns = resolveColumns(
    panelFull ? workspaceWidth : workspaceWidth - panel,
    {
      ...panels,
      inspectorCollapsed:
        panels.inspectorCollapsed || !surf.inspector || communication || workspace === 'replay' || panel > 0,
      sourceWidth: panels.sourceWidth * sourceColumns(sourcePanels),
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
  const docks = dockSizes(columns.stage, workspaceHeight, panels, [consoleHidden ? 'float' : consoleDock, problemsDock]);
  const agentConsole = (dock: Dock) =>
    !views &&
    consoleDock === dock && (
      <ErrorBoundary region="agent console" onClose={() => setConsole(false)}>
        <AgentConsole docked={dock !== 'float'} dockable={docking} hidden={consoleHidden} />
      </ErrorBoundary>
    );
  const problemsPanel = (dock: Dock) =>
    problemsDock === dock && (
      <ErrorBoundary region="problems" onClose={() => setProblems(false)}>
        <Problems docked={dock !== 'float'} />
      </ErrorBoundary>
    );
  const sideDock = (dock: 'left' | 'right') =>
    (docks[dock] > 0 || (consoleHidden && consoleDock === dock)) && (
      <div
        className={`dock dock--${dock}`}
        style={docks[dock] > 0 ? { width: docks[dock] } : { display: 'none' }}
        aria-label={`${dock} dock`}
        role="region"
      >
        {agentConsole(dock)}
        {problemsPanel(dock)}
      </div>
    );
  const sideSplitter = (dock: 'left' | 'right') =>
    docks[dock] > 0 && (
      <Splitter
        label={`Resize ${dock} dock`}
        panel={dock === 'left' ? 'before' : 'after'}
        value={docks[dock]}
        min={LIMITS.dockMin}
        max={Math.max(LIMITS.dockMin, columns.stage - LIMITS.stageMin)}
        onChange={(w) => setPanels({ sideDock: w })}
      />
    );
  const inspectorLeft = panels.inspectorSide === 'left';
  const inspectorHidden = columns.inspector === 0;
  const toggleInspector = () => {
    if (columns.inspectorAutoHidden) setInspectorOverlay((v) => !v);
    else {
      setInspectorOverlay(false);
      setPanels({ inspectorCollapsed: !panels.inspectorCollapsed });
    }
  };
  const inspector = (
    <ErrorBoundary region="inspector" resetKey={repoId}>
      <Inspector onOpenSource={(index) => void openSource(index)} />
    </ErrorBoundary>
  );
  const covered = views ? panelFull : (isPage(workspace) && !sourceControlShown) || sourceControlVisible;
  // Replay plays on the map itself, so there the map is shown.
  const listShown = mapList && surf.navigation && workspace !== 'replay';
  const panelStyle = views && !panelFull ? { left: 'auto', width: panel } : undefined;
  const pageClass = `ws-page${views ? ' ws-page--panel' : ''}`;
  const page =
    isPage(workspace) && !sourceControlShown ? (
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
      <ErrorBoundary region="agent console" onClose={() => setConsole(false)}>
        <AgentConsole docked hidden={!communication} />
      </ErrorBoundary>
    </div>
  );
  const settingsButton = () => setSettingsOpen((o) => !o);
  return (
    <div className={`shell${views ? ' shell--views' : ''}${surf.navigation ? '' : ' shell--bare'}${st().prefs.highContrast ? ' app--hc' : ''}`}>
      {views ? (
        <Rail onSettings={settingsButton} settingsOpen={settingsOpen} />
      ) : (
        surf.navigation && <Sidebar onSettings={settingsButton} settingsOpen={settingsOpen} />
      )}
      <div className={`app app--op-${operating} ${views ? 'app--views' : `app--ws-${workspace}`}${st().prefs.highContrast ? ' app--hc' : ''}`}>
        {views ? (
          <TitleBar onOpenRepository={(p) => void run(p)} />
        ) : (
          <TopBar
            tools={surf.topbarTools}
            onOpenRepository={(p) => void run(p)}
            inspectorOpen={!inspectorHidden || inspectorOverlay}
            onToggleInspector={toggleInspector}
            onCommands={() => usePalette.getState().show('all')}
          />
        )}
        <RiskPanel />
        <GuardianBanner repoId={repoId} />
        {views && (
          <ViewBar
            onCommands={() => usePalette.getState().show('all')}
            inspectorOpen={!inspectorHidden || inspectorOverlay}
            onToggleInspector={toggleInspector}
            sizable={workspaceWidth >= ONE_AT_A_TIME}
          />
        )}
        <main
          ref={workspaceRef}
          className={`workspace${views && workspace === 'replay' ? ' workspace--past' : ''}`}
          style={{
            gridTemplateColumns: gridTemplate(columns, panels.inspectorSide),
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
                  onChange={(w) => setPanels({ inspectorWidth: w })}
                />
              </>
            )}
            <div
              className={`stage${surf.overlays ? '' : ' stage--bare'}${consoleDock === 'float' && problemsDock === 'float' && consoleOpen && !consoleHidden && problemsOpen ? ' stage--both' : ''}`}
            >
              <div className="stage__row">
                {sideDock('left')}
                {sideSplitter('left')}
                <div className={`stage__view${listShown ? ' stage__view--list' : ''}`}>
                  <ErrorBoundary
                    region="3D view"
                    resetKey={repoId}
                    instead={surf.navigation ? { label: 'Show the list', run: () => useViews.getState().setList(true) } : undefined}
                  >
                    <Viewport key={repoId} model={model} onFps={setFps} paused={covered || listShown} />
                  </ErrorBoundary>
                  {listShown && <MapList key={repoId} model={model} />}
                  <FilterNote model={model} />
                  {loading && <div className="stage__loading">Indexing…</div>}
                  {error && (
                    <p className="error stage__error" role="alert">
                      {error}
                    </p>
                  )}
                  {agentConsole('float')}
                  {problemsPanel('float')}
                  {surf.ticker && <Ticker />}
                  {replayOver && (
                    <ErrorBoundary region="replay" resetKey={repoId}>
                      <ReplayDock />
                    </ErrorBoundary>
                  )}
                </div>
                {sideSplitter('right')}
                {sideDock('right')}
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
                      onChange={(h) => setPanels({ bottomDock: h })}
                    />
                  )}
                  <div
                    className="dock dock--bottom"
                    style={docks.bottom > 0 ? { height: docks.bottom } : { display: 'none' }}
                    aria-label="bottom dock"
                    role="region"
                  >
                    {agentConsole('bottom')}
                    {problemsPanel('bottom')}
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
                    onChange={(w) => setPanels({ sourceWidth: Math.round(w / sourceColumns(sourcePanels)) })}
                  />
                )}
                {/* Kept mounted while hidden (other operating modes), so unsaved edits survive. */}
                <div className="source-col" style={showSource ? undefined : { display: 'none' }}>
                  <ErrorBoundary region="source view" resetKey={source?.path} onClose={() => st().setSource(null)}>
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
                  onChange={(w) => setPanels({ inspectorWidth: w })}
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
              showProblems(mapHidden || !problemsOpen);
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
                keepSourceControl(repoId);
                setGitOverPage((v) => !v);
              }}
            >
              Git
            </button>
          )}
          {/* The new layout has these in its title bar (Attention, agents) and its View menu. */}
          {!views && (bridge.canRunAgents || bridge.canRunChecks) && <Notifications />}
          {!views && <button
            className={`btn btn--ghost agents-toggle${runningAgents ? ' is-live' : ''}`}
            onClick={toggleConsole}
            aria-expanded={consoleOpen && !(surf.navigation && hidesConsole(workspace))}
          >
            Agents{unread ? ` · ${unread} unread` : ''}
            {runningAgents ? ` · ${runningAgents} working` : ''}
          </button>}
          {!views && surf.statusDetails && <ModeSwitch />}
          {views ? <ViewMenu /> : <OperatingSwitch />}
          {/* The sidebar shows the runtime and Settings; minimal modes keep them here. */}
          {!surf.navigation && (
            <button className="btn btn--ghost" onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen}>
              View
            </button>
          )}
        </footer>
        {settingsOpen && <Settings sheet={views} onClose={() => setSettingsOpen(false)} />}
        {palette && <CommandPalette openFile={(index) => void openSource(index)} />}
        <ContextMenu />
        <PanelNotice />
        <ShortcutsDialog />
        {onboarding}
      </div>
    </div>
  );
}
