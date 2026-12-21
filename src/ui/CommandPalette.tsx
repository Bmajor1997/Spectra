import { useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { search } from '../scene/search';
import { useAgents } from '../state/agents';
import { useDiagnostics } from '../state/diagnostics';
import { useSpectra } from '../state/store';
import { OPERATING, surfaces } from './operating';
import { rank, type Command } from './palette';

const STAR_MODES = [
  { id: 'universe', label: 'Universe' },
  { id: 'focus', label: 'Focus' },
  { id: 'detail', label: 'Full detail' },
] as const;

/** Commands available right now. Files and folders come first when the query matches them. */
function useCommands(query: string, openFile: (index: number) => void): Command[] {
  const model = useSpectra((s) => s.model);
  const selected = useSpectra((s) => s.selected);
  const prefs = useSpectra((s) => s.prefs);
  return useMemo(() => {
    const s = useSpectra.getState;
    const out: Command[] = [];
    // Ambient and Compact hide the agent console, Problems and source panels: commands that only
    // act there are left out, and files are shown in space instead of opened in a hidden editor.
    const surf = surfaces(prefs.operating);
    if (model) {
      out.push(
        { id: 'overview', group: 'Navigate', title: 'Overview of the repository', keys: 'Home', run: () => s().overview() },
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
            if (p !== null) s().focusNode(p);
          },
        },
        ...STAR_MODES.map(
          (m): Command => ({ id: `stars-${m.id}`, group: 'View', title: `Stars: ${m.label}`, run: () => s().setMode(m.id) }),
        ),
        {
          id: 'labels',
          group: 'View',
          title: prefs.showLabels ? 'Hide star labels' : 'Show star labels',
          run: () => s().setPrefs({ showLabels: !prefs.showLabels }),
        },
        {
          id: 'motion',
          group: 'View',
          title: prefs.reducedMotion ? 'Allow motion' : 'Reduce motion',
          terms: 'animation accessibility',
          run: () => s().setPrefs({ reducedMotion: !prefs.reducedMotion }),
        },
        {
          id: 'contrast',
          group: 'View',
          title: prefs.highContrast ? 'Standard contrast' : 'High contrast',
          terms: 'accessibility',
          run: () => s().setPrefs({ highContrast: !prefs.highContrast }),
        },
        ...OPERATING.filter((o) => o.id !== prefs.operating).map(
          (o): Command => ({
            id: `layout-${o.id}`,
            group: 'Layout',
            title: `Layout: ${o.label}`,
            terms: o.hint,
            run: () => s().setPrefs({ operating: o.id }),
          }),
        ),
      );
    }
    if (model && surf.overlays) {
      const target = selected !== null ? model.nodes[selected] : model.nodes[0];
      out.push(
        { id: 'console', group: 'Agents', title: 'Open agent console', run: () => useAgents.getState().setConsole(true) },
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
        { id: 'problems', group: 'Diagnostics', title: 'Open problems and checks', run: () => useDiagnostics.getState().setPanel(true) },
        { id: 'next-problem', group: 'Diagnostics', title: 'Next problem', keys: 'F8', run: () => useDiagnostics.getState().step(1) },
        {
          id: 'prev-problem',
          group: 'Diagnostics',
          title: 'Previous problem',
          keys: 'Shift+F8',
          run: () => useDiagnostics.getState().step(-1),
        },
      );
    }
    if (bridge.canPick)
      out.push({
        id: 'open-repo',
        group: 'Repository',
        title: 'Open another repository…',
        terms: 'folder picker',
        run: () => void s().openRepository(bridge.pickRepository()),
      });
    if (model && query.trim()) {
      const files = search(model.nodes, query, 8).map((h): Command => {
        const n = model.nodes[h.index];
        return n.kind === 'file'
          ? {
              id: `file-${n.id}`,
              group: 'File',
              title: n.path,
              run: () => (s().focusNode(h.index), surf.source && openFile(h.index)),
            }
          : { id: `dir-${n.id}`, group: 'Folder', title: n.path, run: () => s().focusNode(h.index) };
      });
      return [...files, ...out];
    }
    return out;
  }, [model, selected, prefs, query, openFile]);
}

/** Ctrl+K / Ctrl+Shift+P: find a command, file or folder and run it. */
export function CommandPalette({ onClose, openFile }: { onClose: () => void; openFile: (index: number) => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const commands = useCommands(query, openFile);
  const ranked = useMemo(() => {
    const files = commands.filter((c) => c.group === 'File' || c.group === 'Folder');
    const rest = rank(
      commands.filter((c) => c.group !== 'File' && c.group !== 'Folder'),
      query,
    );
    // File hits are already ranked by the path search; keep them after strong command matches.
    const strong = rest.filter((r) => r.score >= 20);
    return [
      ...strong.map((r) => ({ command: r.command, matches: r.matches })),
      ...files.map((command) => ({ command, matches: [] as number[] })),
      ...rest.filter((r) => r.score < 20).map((r) => ({ command: r.command, matches: r.matches })),
    ].slice(0, 40);
  }, [commands, query]);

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
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    document.getElementById(`palette-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (i: number) => {
    const item = ranked[i];
    if (!item) return;
    onClose();
    item.command.run();
  };

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        // A click outside dismisses without taking focus, so it returns to where it was.
        e.preventDefault();
        onClose();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onMouseDown={(e) => {
          e.stopPropagation();
          // Keep focus in the input so Escape and the arrow keys keep working after a click.
          if (e.target !== input.current) e.preventDefault();
        }}
        onKeyDown={(e) => {
          // While the palette is open, keys stay here: no background shortcut (such as Ctrl+P
          // focusing the search) and no Tab out to controls behind the backdrop.
          e.stopPropagation();
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && !e.shiftKey) e.preventDefault();
          if (e.key === 'Tab') {
            e.preventDefault();
            input.current?.focus();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(ranked.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            run(active);
          }
        }}
      >
        <input
          ref={input}
          className="palette__input"
          placeholder="Type a command, file or folder…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={ranked.length ? `palette-${active}` : undefined}
          aria-label="Command"
          spellCheck={false}
        />
        <ul className="palette__list" id="palette-list" role="listbox" aria-label="Commands">
          {ranked.length === 0 && <li className="palette__empty">No matching command, file or folder.</li>}
          {ranked.map(({ command, matches }, i) => (
            <li
              key={command.id}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === active}
              className={`palette__item${i === active ? ' is-active' : ''}`}
              onMouseMove={() => setActive(i)}
              onClick={() => run(i)}
            >
              <span className="palette__group">{command.group}</span>
              <span className="palette__title">
                {matches.length ? [...command.title].map((ch, k) => (matches.includes(k) ? <mark key={k}>{ch}</mark> : ch)) : command.title}
              </span>
              {command.keys && <kbd className="palette__keys">{command.keys}</kbd>}
            </li>
          ))}
        </ul>
        <div className="palette__foot">
          ↑↓ choose · Enter run · Esc close · Agent sends, Git writes and Stop all agents stay in their panels
        </div>
      </div>
    </div>
  );
}
