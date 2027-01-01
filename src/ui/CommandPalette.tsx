import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { search } from '../scene/search';
import { useAgents } from '../state/agents';
import { useDiagnostics } from '../state/diagnostics';
import { useSpectra } from '../state/store';
import { with_navigation } from './menus';
import { OPERATING, surfaces } from './operating';
import { useFind } from '../state/search';
import { rank_commands, usePalette, type Command } from './palette';
import type { BoardView } from '../agents/assignments';
import { AGENT_NAME } from '../agents/conversation';
import { participant } from '../agents/participants';
import { useCenter } from '../guardian/center';
import { FILTERS } from '../scene/lens';
import { useLens, useOpenRisks } from '../state/lens';
import { go_to_risk, useRiskList } from '../state/risks';
import { global_search, parse_session_key, type HitTarget, type Sources } from '../state/globalSearch';
import { useOnboarding } from '../state/onboarding';
import { PLANNED, useShell } from '../state/shell';
import { place_name, show_problems, useViews } from '../state/views';
import { WORKSPACE_ITEMS } from './Sidebar';
import { canDetach, main_to_next_display, PANEL_NAME, PANELS, usePanels } from '../state/panels';
import { useLayouts } from '../state/layouts';
import { useShortcutsDialog } from './ShortcutsDialog';
import { DOCK_LABEL, DOCKS } from './layout';

const HIT_GROUP = {
  agent: 'Agent',
  conversation: 'Conversation',
  assignment: 'Assignment',
  incident: 'Incident',
} as const;

function go_to(t: HitTarget) {
  with_navigation();
  if (t.kind === 'session') useAgents.getState().open_session(t.agent, t.slot);
  else if (t.kind === 'mission') useShell.getState().go('mission');
  else {
    useCenter.getState().go('Threats and Incidents', t.incident, t.at);
    useShell.getState().go('guardian');
  }
}

/** The open repository's assignments, read once when the palette opens (desktop only). */
function useAssignments(repoId: string | null) {
  const [items, set_items] = useState<Sources['assignments']>([]);
  useEffect(() => {
    if (!repoId || bridge.kind !== 'tauri') return;
    let live = true;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<BoardView>('assignments_list', { repoId }))
      .then(
        (b) =>
          live &&
          set_items(b.items.map((c) => ({ id: c.id, title: c.title, objective: c.objective, status: c.status }))),
      )
      .catch(() => {
        /* The board could not be read: assignments are simply not searched. */
      });
    return () => {
      live = false;
    };
  }, [repoId]);
  return items;
}

/** Global search hits (agents, conversations, assignments, incidents) as palette entries. */
function useSearchHits(query: string): Command[] {
  const repoId = useSpectra((s) => s.repoId);
  const version = useAgents((s) => s.version);
  const feed = useCenter((s) => s.feed);
  const risks = useOpenRisks();
  const assignments = useAssignments(repoId);
  return useMemo(() => {
    if (!repoId || !query.trim()) return [];
    const sessions: Sources['sessions'] = [];
    const messages: Sources['messages'] = [];
    for (const [key, c] of useAgents.getState().conversations) {
      const who = parse_session_key(key, repoId);
      if (!who) continue;
      const label = `${AGENT_NAME[who.agent]} ${participant(who.agent, who.slot)}`;
      sessions.push({ ...who, label, running: c.running().length > 0 });
      for (const e of c.entries)
        if (e.kind === 'prompt' || e.kind === 'message' || e.kind === 'result' || e.kind === 'error')
          messages.push({
            ...who,
            label,
            id: e.id,
            at: e.at,
            from: e.speaker === 'human' ? (e.via ?? 'You') : AGENT_NAME[e.speaker],
            text: e.text,
          });
    }
    const incidents = feed.filter((a) => a.repo === repoId || a.repo === null);
    return global_search({ sessions, messages, assignments, incidents, risks }, query).map(
      (h): Command => ({
        id: h.id,
        group: HIT_GROUP[h.kind],
        title: h.title,
        detail: h.detail,
        run: () => go_to(h.target),
      }),
    );
    // version: conversations change in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId, query, version, feed, assignments, risks]);
}

const STAR_MODES = [
  { id: 'universe', label: 'Universe' },
  { id: 'focus', label: 'Nearby' },
  { id: 'detail', label: 'Full detail' },
] as const;

/** Commands available right now. Files and folders come first when the query matches them. */
function useCommands(query: string, scope: 'all' | 'files', open_file: (index: number) => void): Command[] {
  const model = useSpectra((s) => s.model);
  const openRepo = useSpectra((s) => s.repoId);
  const selected = useSpectra((s) => s.selected);
  const prefs = useSpectra((s) => s.prefs);
  const filter = useLens((s) => s.filter);
  const focusRisks = useLens((s) => s.focusRisks);
  const risks = useOpenRisks();
  return useMemo(() => {
    const s = useSpectra.getState;
    const out: Command[] = [];
    // Ambient and Compact hide the agent console, Problems and source panels: commands that only
    // act there are left out, and files are shown in space instead of opened in a hidden editor.
    const surf = surfaces(prefs.operating);
    if (model) {
      out.push(
        {
          id: 'overview',
          group: 'Navigate',
          title: 'Overview of the repository',
          keys: 'Home',
          run: () => s().overview(),
        },
        { id: 'back', group: 'Navigate', title: 'Back', keys: 'Alt+←', run: () => s().back() },
        { id: 'forward', group: 'Navigate', title: 'Forward', keys: 'Alt+→', run: () => s().forward() },
        {
          id: 'up',
          group: 'Navigate',
          title: 'Up one folder',
          keys: 'Backspace',
          terms: 'parent',
          run: () => {
            const p = model.nodes[s().focus].parent;
            if (p !== null) s().focus_node(p);
          },
        },
        ...STAR_MODES.map(
          (m): Command => ({
            id: `stars-${m.id}`,
            group: 'View',
            title: `Stars: ${m.label}`,
            run: () => s().set_mode(m.id),
          }),
        ),
        ...(surf.navigation
          ? [
              {
                id: 'map-list',
                group: 'View',
                title: useViews.getState().list ? 'Show the repository as a map' : 'Show the repository as a list',
                terms: 'tree files folders accessibility 3D',
                run: () => {
                  useViews.getState().set_list(!useViews.getState().list);
                  useShell.getState().go('explorer');
                },
              } satisfies Command,
            ]
          : []),
        ...FILTERS.filter((f) => f !== filter).map(
          (f): Command => ({
            id: `filter-${f}`,
            group: 'View',
            title: `Map: show ${f === 'all' ? 'everything' : f === 'changed' ? 'only changed files' : f === 'risks' ? 'only files with security risks' : 'only files agents went to'}`,
            terms: 'filter',
            run: () => useLens.getState().set_filter(f),
          }),
        ),
        {
          id: 'risks',
          group: 'Security',
          title: 'Security risks: open the list',
          terms: 'vulnerability incident findings guardian',
          run: () => useRiskList.setState({ open: true, only: null, level: null }),
        },
        ...(risks.length
          ? [
              ...(
                [
                  ['worst', 'Go to the most serious security risk'],
                  [1, 'Next security risk'],
                  [-1, 'Previous security risk'],
                ] as const
              ).map(
                ([to, title]): Command => ({
                  id: `risk-${to}`,
                  group: 'Security',
                  title,
                  terms: 'vulnerability incident locate',
                  run: () => void go_to_risk(risks, to),
                }),
              ),
              {
                id: 'risk-focus',
                group: 'Security',
                title: focusRisks ? 'Leave security focus' : 'Security focus: dim everything without a risk',
                run: () => useLens.setState({ focusRisks: !focusRisks }),
              } satisfies Command,
            ]
          : []),
        {
          id: 'labels',
          group: 'View',
          title: prefs.showLabels ? 'Hide star labels' : 'Show star labels',
          run: () => s().set_prefs({ showLabels: !prefs.showLabels }),
        },
        {
          id: 'motion',
          group: 'View',
          title: prefs.reducedMotion ? 'Allow motion' : 'Reduce motion',
          terms: 'animation accessibility',
          run: () => s().set_prefs({ reducedMotion: !prefs.reducedMotion }),
        },
        {
          id: 'contrast',
          group: 'View',
          title: prefs.highContrast ? 'Standard contrast' : 'High contrast',
          terms: 'accessibility',
          run: () => s().set_prefs({ highContrast: !prefs.highContrast }),
        },
        ...useLayouts.getState().items.map(
          (l): Command => ({
            id: `saved-layout-${l.name}`,
            group: 'Layout',
            title: `Apply saved layout: ${l.name}`,
            run: () => useLayouts.getState().apply(l.name),
          }),
        ),
        {
          id: 'layout-reset',
          group: 'Layout',
          title: 'Reset to the default layout',
          run: () => useLayouts.getState().reset(),
        },
        {
          id: 'inspector-side',
          group: 'Layout',
          title: prefs.panels.inspectorSide === 'left' ? 'Move inspector to the right' : 'Move inspector to the left',
          terms: 'dock',
          run: () =>
            s().set_prefs({
              panels: { ...s().prefs.panels, inspectorSide: prefs.panels.inspectorSide === 'left' ? 'right' : 'left' },
            }),
        },
        ...(surf.overlays
          ? (['consoleDock', 'problemsDock'] as const).flatMap((key) =>
              DOCKS.filter((d) => d !== prefs.panels[key]).map(
                (d): Command => ({
                  id: `${key}-${d}`,
                  group: 'Layout',
                  title: `${key === 'consoleDock' ? 'Agent console' : 'Problems'}: ${DOCK_LABEL[d].toLowerCase()}`,
                  terms: 'dock panel',
                  run: () => s().set_prefs({ panels: { ...s().prefs.panels, [key]: d } }),
                }),
              ),
            )
          : []),
        ...(canDetach && openRepo
          ? PANELS.map(
              (p): Command => ({
                id: `detach-${p}`,
                group: 'Layout',
                title: `Open ${PANEL_NAME[p]} in its own window`,
                terms: 'detach window monitor display panel',
                run: () => usePanels.getState().detach(p, openRepo),
              }),
            )
          : []),
        ...(canDetach
          ? [
              {
                id: 'next-display',
                group: 'Layout',
                title: 'Move Spectra to the next display',
                terms: 'monitor screen multi-monitor',
                run: () =>
                  void main_to_next_display()
                    .then((why) => why && usePanels.setState({ error: why }))
                    .catch((e: unknown) => usePanels.setState({ error: String(e) })),
              } satisfies Command,
            ]
          : []),
        ...OPERATING.filter((o) => o.id !== prefs.operating).map(
          (o): Command => ({
            id: `layout-${o.id}`,
            group: 'Layout',
            title: `Layout: ${o.label}`,
            terms: o.hint,
            run: () => s().set_prefs({ operating: o.id }),
          }),
        ),
      );
    }
    if (model && surf.overlays) {
      const target = selected !== null ? model.nodes[selected] : model.nodes[0];
      if (bridge.kind !== 'web') out.push(
        {
          id: 'console',
          group: 'Agents',
          title: 'Open agent console',
          run: () => {
            useAgents.getState().reveal();
            useAgents.getState().set_console(true);
          },
        },
        ...(['claude-code', 'codex'] as const).map(
          (a): Command => ({
            id: `ask-${a}`,
            group: 'Agents',
            title: `Ask ${a === 'codex' ? 'Codex' : 'Claude Code'} about ${target.path || 'this repository'}`,
            terms: 'draft prompt',
            // Opens the console with a draft; nothing is sent until the user presses Send.
            run: () => useAgents.getState().ask(a, target.path),
          }),
        ),
      );
      out.push(
        {
          id: 'problems',
          group: 'Diagnostics',
          title: 'Open problems and checks',
          run: () => show_problems(true),
        },
        {
          id: 'next-problem',
          group: 'Diagnostics',
          title: 'Next problem',
          keys: 'F8',
          run: () => useDiagnostics.getState().step(1),
        },
        {
          id: 'prev-problem',
          group: 'Diagnostics',
          title: 'Previous problem',
          keys: 'Shift+F8',
          run: () => useDiagnostics.getState().step(-1),
        },
      );
    }
    if (model && surf.navigation) {
      const here = useShell.getState().workspace;
      const { views, set_views } = useShell.getState();
      if (bridge.kind !== 'web') out.push({
        id: 'new-layout',
        group: 'Layout',
        title: views ? 'Return to the classic layout' : 'Switch to the new layout',
        terms: 'four views permanent map shell',
        run: () => set_views(!views),
      });
      for (const w of WORKSPACE_ITEMS)
        if (w.id !== here && !PLANNED.has(w.id))
          out.push({
            id: `go-${w.id}`,
            group: views ? 'View' : 'Workspace',
            title: `Go to ${views ? place_name(w.id) : w.label}`,
            // The classic name still finds it.
            terms: w.label,
            run: () => useShell.getState().go(w.id),
          });
      if (here === 'replay')
        out.push({
          id: 'live',
          group: 'Workspace',
          title: 'Return to Live',
          run: () => useShell.getState().go('explorer'),
        });
    }
    out.push({
      id: 'shortcuts',
      group: 'Workspace',
      title: 'Keyboard shortcuts',
      keys: 'Ctrl+/',
      terms: 'keys help',
      run: () => useShortcutsDialog.getState().set(true),
    });
    if (bridge.kind !== 'web')
      out.push({
        id: 'setup',
        group: 'Workspace',
        title: 'Setup guide',
        terms: 'onboarding resume',
        run: () => useOnboarding.getState().show(),
      });
    if (bridge.canPick)
      out.push({
        id: 'open-repo',
        group: 'Repository',
        title: 'Open another repository…',
        terms: 'folder picker',
        run: () => void s().open_repository(bridge.pick_repository()),
      });
    if (model && query.trim()) {
      const files = search(model.nodes, query, scope === 'files' ? 12 : 8).map((h): Command => {
        const n = model.nodes[h.index];
        return n.kind === 'file'
          ? {
              id: `file-${n.id}`,
              group: 'File',
              title: n.path,
              run: () => (s().focus_node(h.index), surf.source && open_file(h.index)),
            }
          : { id: `dir-${n.id}`, group: 'Folder', title: n.path, run: () => s().focus_node(h.index) };
      });
      const text = query.trim();
      return [
        ...files,
        ...out,
        {
          id: 'text',
          group: 'Text',
          title: `Find “${text}” in the text of files`,
          keys: 'Ctrl+Shift+F',
          run: () => useFind.getState().find(text),
        },
      ];
    }
    return out;
  }, [filter, model, selected, prefs, query, scope, open_file, openRepo, focusRisks, risks]);
}

/** The one search: files, text, agents, conversations, assignments, incidents and commands. */
export function CommandPalette({ open_file }: { open_file: (index: number) => void }) {
  const scope = usePalette((s) => s.scope) ?? 'all';
  const on_close = () => usePalette.getState().show(null);
  const [query, set_query] = useState('');
  const [active, set_active] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const commands = useCommands(query, scope, open_file);
  const hits = useSearchHits(query);
  const ranked = useMemo(() => {
    const files = commands.filter((c) => c.group === 'File' || c.group === 'Folder');
    const text = commands.filter((c) => c.group === 'Text');
    if (scope === 'files') return [...files, ...text].map((command) => ({ command, matches: [] as number[] }));
    const rest = rank_commands(
      commands.filter((c) => c.group !== 'File' && c.group !== 'Folder' && c.group !== 'Text'),
      query,
    );
    // File hits are already ranked by the path search; keep them after strong command matches.
    // A command is a strong match when the query appears in its title as written; letters
    // scattered through a title ("parser" in "Open another repository") come after search hits.
    const q = query.trim().toLowerCase();
    const is_strong = (r: (typeof rest)[number]) => r.score >= 20 && r.command.title.toLowerCase().includes(q);
    const strong = rest.filter(is_strong);
    return [
      ...strong.map((r) => ({ command: r.command, matches: r.matches })),
      ...files.map((command) => ({ command, matches: [] as number[] })),
      ...hits.map((command) => ({ command, matches: [] as number[] })),
      ...text.map((command) => ({ command, matches: [] as number[] })),
      ...rest.filter((r) => !is_strong(r)).map((r) => ({ command: r.command, matches: r.matches })),
    ].slice(0, 60);
  }, [commands, hits, query, scope]);

  // Opened over an editor (or any control): dismissing returns the keyboard there, unless the
  // command that ran moved focus somewhere on purpose.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    input.current?.focus();
    return () => {
      const now = document.activeElement;
      if ((!now || now === document.body) && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  useEffect(() => set_active(0), [query, scope]);
  useEffect(() => {
    document.getElementById(`palette-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (i: number) => {
    const item = ranked[i];
    if (!item) return;
    on_close();
    item.command.run();
  };

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        // A click outside dismisses without taking focus, so it returns to where it was.
        e.preventDefault();
        on_close();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-label="Search and commands"
        onMouseDown={(e) => {
          e.stopPropagation();
          // Keep focus in the input so Escape and the arrow keys keep working after a click.
          if (e.target !== input.current) e.preventDefault();
        }}
        onKeyDown={(e) => {
          // While the palette is open, keys stay here: no background shortcut (such as Ctrl+P
          // for the browser's print) and no Tab out to controls behind the backdrop: it changes the scope.
          e.stopPropagation();
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && !e.shiftKey) e.preventDefault();
          if (e.key === 'Tab') {
            e.preventDefault();
            usePalette.getState().show(scope === 'files' ? 'all' : 'files');
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            on_close();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            set_active((a) => Math.min(ranked.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            set_active((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            run(active);
          }
        }}
      >
        <input
          ref={input}
          className="palette__input"
          placeholder={
            scope === 'files'
              ? 'Search files and folders…'
              : 'Search files, text, agents, conversations, assignments, incidents, commands…'
          }
          value={query}
          onChange={(e) => set_query(e.target.value)}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={ranked.length ? `palette-${active}` : undefined}
          aria-label="Search"
          spellCheck={false}
        />
        <ul className="palette__list" id="palette-list" role="listbox" aria-label="Results">
          {ranked.length === 0 && (
            <li className="palette__empty">{query.trim() ? 'Nothing matches.' : 'Type part of a name or path.'}</li>
          )}
          {ranked.map(({ command, matches }, i) => (
            <li
              key={command.id}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === active}
              className={`palette__item${i === active ? ' is-active' : ''}`}
              onMouseMove={() => set_active(i)}
              onClick={() => run(i)}
            >
              <span className="palette__group">{command.group}</span>
              <span className="palette__title">
                {matches.length
                  ? [...command.title].map((ch, k) => (matches.includes(k) ? <mark key={k}>{ch}</mark> : ch))
                  : command.title}
              </span>
              {command.detail && <span className="palette__detail">{command.detail}</span>}
              {command.keys && <kbd className="palette__keys">{command.keys}</kbd>}
            </li>
          ))}
        </ul>
        <div className="palette__foot">
          ↑↓ choose · Enter run · Tab {scope === 'files' ? 'search everything' : 'only files and folders'} · Esc close · Agent sends, Git writes and Stop all agents stay in their panels
        </div>
      </div>
    </div>
  );
}
