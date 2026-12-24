import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AGENT_NAME } from '../agents/conversation';
import { state_text } from '../agents/presence';
import { useMapFilter, useMapRisks, usePresences } from '../state/lens';
import { label_of, risk_marks } from '../scene/risks';
import { line_for, list_rows, type SceneModel } from '../scene/model';
import { useAgents } from '../state/agents';
import { useDiagnostics } from '../state/diagnostics';
import { useSpectra } from '../state/store';
import { open_from_event } from './ContextMenu';
import { node_menu, open_file } from './menus';

const ROW = 28;
/** Rows kept ready above and below what is on screen. */
const SPARE = 12;

/**
 * The map as a list: the same files, folders, selection, changes, problems and agents, for a screen
 * reader, a keyboard, or a computer that cannot draw the map. Only the rows on screen are built.
 */
export function MapList({ model }: { model: SceneModel }) {
  const selected = useSpectra((s) => s.selected);
  const focus = useSpectra((s) => s.focus);
  const repoId = useSpectra((s) => s.repoId);
  const problems = useDiagnostics((s) => s.for_repo(repoId));
  const agents = usePresences(model);
  const risks = useMapRisks();
  const active = selected ?? focus;
  const activePath = model.nodes[active]?.path ?? '';
  // By path: a rescan gives nodes new numbers.
  const [open, set_open] = useState<ReadonlySet<string>>(() => new Set(['']));
  const box = useRef<HTMLDivElement>(null);
  const [view, set_view] = useState({ top: 0, height: 800 });

  // What is selected anywhere (search, breadcrumbs, a link) is in view here: its folders open.
  useEffect(() => {
    set_open((now) => {
      const above = model.ancestors(active).map((i) => model.nodes[i].path);
      return above.every((p) => now.has(p)) ? now : new Set([...now, ...above]);
    });
    // The path, not the number: a rescan alone must not reopen what was closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath]);
  const { only } = useMapFilter(model);
  const rows = useMemo(() => list_rows(model.nodes, open, only), [model, open, only]);
  // What is inside a closed folder is shown on the folder, the selection too: there is always an active line.
  const listed = useMemo(() => new Set(rows.map((r) => r.node)), [rows]);
  const line = line_for(model.nodes, listed, active);
  const at = rows.findIndex((r) => r.node === line);
  useEffect(() => {
    const el = box.current;
    if (!el || at < 0) return;
    if (at * ROW < el.scrollTop) el.scrollTop = at * ROW;
    else if ((at + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (at + 1) * ROW - el.clientHeight;
    // Only when the selection moves: scrolling away from it is the reader's choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, line === active]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => set_view({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const errors = useMemo(() => {
    const n = new Map<number, number>();
    for (const p of problems) {
      const node = p.severity === 'error' && !p.security ? model.byPath.get(p.path) : undefined;
      if (node === undefined) continue;
      const line = line_for(model.nodes, listed, node);
      n.set(line, (n.get(line) ?? 0) + 1);
    }
    return n;
  }, [problems, model, listed]);
  const riskAt = useMemo(
    () => new Map(risk_marks(model, risks, (i) => listed.has(i)).map((m) => [m.node, m])),
    [model, risks, listed],
  );
  const agentsAt = useMemo(() => {
    const at = new Map<number, typeof agents>();
    for (const a of agents) {
      const line = line_for(model.nodes, listed, a.node);
      at.set(line, [...(at.get(line) ?? []), a]);
    }
    return at;
  }, [agents, model, listed]);

  const st = useSpectra.getState;
  const toggle = (path: string, on: boolean) =>
    set_open((now) => {
      const next = new Set(now);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  const enter = (i: number) => {
    const n = model.nodes[i];
    if (n.kind === 'file') return open_file(i);
    toggle(n.path, !open.has(n.path));
    st().focus_node(i);
  };
  const on_key_down = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const row = rows[at];
    const n = row && model.nodes[row.node];
    const to = (i: number) =>
      rows[Math.max(0, Math.min(rows.length - 1, i))] &&
      st().select(rows[Math.max(0, Math.min(rows.length - 1, i))].node);
    const page = Math.max(1, Math.floor(view.height / ROW) - 1);
    if (e.key === 'ArrowDown') to(at + 1);
    else if (e.key === 'ArrowUp') to(at - 1);
    else if (e.key === 'PageDown') to(at + page);
    else if (e.key === 'PageUp') to(at - page);
    else if (e.key === 'Home') to(0);
    else if (e.key === 'End') to(rows.length - 1);
    else if (e.key === 'ArrowRight' && row) {
      if (row.open === false) toggle(n!.path, true);
      else if (row.open && n!.children.length) to(at + 1);
    } else if (e.key === 'ArrowLeft' && row) {
      if (row.open) toggle(n!.path, false);
      else if (n!.parent !== null) st().select(n!.parent);
    } else if (e.key === 'Enter' && row) enter(row.node);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const first = Math.max(0, Math.floor(view.top / ROW) - SPARE);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + SPARE);
  const id = (i: number) => `maplist-${i}`;
  return (
    <div
      className="maplist"
      role="tree"
      aria-label={`Files and folders of ${model.scene.repo.name}`}
      aria-activedescendant={at >= first && at < last ? id(rows[at].node) : undefined}
      tabIndex={0}
      ref={box}
      onScroll={(e) => set_view({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
      onKeyDown={on_key_down}
    >
      <div className="maplist__rows" role="presentation" style={{ height: rows.length * ROW }}>
        {rows.slice(first, last).map((r, i) => {
          const n = model.nodes[r.node];
          const bad = errors.get(r.node);
          const risk = riskAt.get(r.node);
          return (
            <div
              key={n.id}
              id={id(r.node)}
              className="maplist__row"
              role="treeitem"
              aria-level={r.level}
              aria-posinset={r.at}
              aria-setsize={r.of}
              aria-expanded={r.open ?? undefined}
              aria-selected={r.node === line}
              style={{ top: (first + i) * ROW, paddingLeft: 8 + (r.level - 1) * 16 }}
              onClick={(e) => {
                // The arrow opens and closes; the rest of the line goes there, as a star does.
                if ((e.target as HTMLElement).closest('.maplist__twist') && r.open !== null) toggle(n.path, !r.open);
                else if (n.kind === 'file') open_file(r.node);
                else {
                  if (!r.open) toggle(n.path, true);
                  st().focus_node(r.node);
                }
              }}
              data-ctx
              onContextMenu={(e) => {
                st().select(r.node);
                open_from_event(e, n.path || n.name, node_menu(r.node));
              }}
            >
              <span className="maplist__twist" aria-hidden="true">
                {r.open === null ? '' : r.open ? '▾' : '▸'}
              </span>
              <span className={`dot dot--${n.kind}`} aria-hidden="true" />
              <span className="maplist__name">{n.name}</span>
              {n.change && <span className={`badge badge--${n.change}`}>{n.change}</span>}
              <span className="maplist__facts">
                {(agentsAt.get(r.node) ?? []).map((a) => (
                  <button
                    key={a.key}
                    className="tl-link maplist__agent"
                    tabIndex={-1}
                    title={`${AGENT_NAME[a.agent]} was last seen at ${model.nodes[a.node].path || n.name}. Open the session.`}
                    onClick={(e) => {
                      e.stopPropagation();
                      useAgents.getState().open_session(a.agent, a.slot);
                    }}
                  >
                    {a.id} {state_text(a)}
                  </button>
                ))}
                {risk && (
                  <span className={`risk-word risk--${risk.worst}`}>
                    <span className="risk-dot" aria-hidden="true" /> {label_of(risk, true)}
                  </span>
                )}
                {bad && <span className="tone-error">{bad === 1 ? '1 error' : `${bad} errors`}</span>}
                {n.kind !== 'file' && n.changedBelow > 0 && <span>{n.changedBelow} changed</span>}
                {n.kind !== 'file' && <span>{n.files === 1 ? '1 file' : `${n.files} files`}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
