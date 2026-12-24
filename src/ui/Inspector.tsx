import { useAgents } from '../state/agents';
import { folder_contents } from '../scene/model';
import { useSpectra } from '../state/store';
import { useOpenRisks } from '../state/lens';
import { useRiskList } from '../state/risks';
import { counts_text, risks_in, count_risks } from '../scene/risks';
import { open_from_event } from './ContextMenu';
import { node_menu } from './menus';

function format_bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const changeLabel: Record<string, string> = {
  modified: 'Modified',
  added: 'Added (staged)',
  deleted: 'Deleted',
  renamed: 'Renamed',
  untracked: 'Untracked',
  conflicted: 'Conflicted',
};

/**
 * Selection details, contextual actions and an accessible navigator that
 * mirrors the spatial focus as a keyboard/screen-reader friendly tree.
 */
export function Inspector({ on_open_source }: { on_open_source: (index: number) => void }) {
  const model = useSpectra((s) => s.model)!;
  const focus = useSpectra((s) => s.focus);
  const selected = useSpectra((s) => s.selected);
  const focus_node = useSpectra((s) => s.focus_node);
  const select = useSpectra((s) => s.select);
  const expanded = useSpectra((s) => s.expanded);
  const ask = useAgents((s) => s.ask);
  const availability = useAgents((s) => s.availability);
  // An agent whose CLI was not found cannot answer: its button says so instead of opening a draft.
  const missing = (agent: 'claude-code' | 'codex') =>
    availability !== null && !availability.some((a) => a.agent === agent && a.found);
  const toggle_expanded = useSpectra((s) => s.toggle_expanded);
  const target = selected ?? focus;
  const n = model.nodes[target];
  const f = model.nodes[focus];
  const children = folder_contents(model.nodes, focus);
  const risks = count_risks(risks_in(model, useOpenRisks(), target));

  return (
    <aside className="inspector" aria-label="Inspector">
      <section className="panel">
        <header className="panel__head">
          <span className={`dot dot--${n.kind}`} aria-hidden="true" />
          <h2 className="panel__title" title={n.path || n.name}>
            {n.name}
          </h2>
        </header>
        <dl className="facts">
          <dt>Path</dt>
          <dd className="mono">{n.path || '/'}</dd>
          {n.kind === 'file' ? (
            <>
              <dt>Size</dt>
              <dd>{format_bytes(n.size)}</dd>
            </>
          ) : (
            <>
              <dt>Contents</dt>
              <dd>
                {n.files} files · {n.descendants - n.files} folders
              </dd>
            </>
          )}
          {n.change && (
            <>
              <dt>Working tree</dt>
              <dd>
                <span className={`badge badge--${n.change}`}>{changeLabel[n.change]}</span>
              </dd>
            </>
          )}
          {n.kind !== 'file' && n.changedBelow > 0 && (
            <>
              <dt>Uncommitted</dt>
              <dd>{n.changedBelow} changed below</dd>
            </>
          )}
          {risks && (
            <>
              <dt>Risks</dt>
              <dd>
                <button
                  className={`tl-link risk-word risk--${risks.worst}`}
                  title="List them"
                  onClick={() =>
                    useRiskList.setState({
                      open: true,
                      level: null,
                      only: { ids: risks.ids, name: n.path || n.name },
                    })
                  }
                >
                  <span className="risk-dot" aria-hidden="true" /> {counts_text(risks.counts)}
                  {n.kind !== 'file' && ' inside'}
                </button>
              </dd>
            </>
          )}
          {n.isSymlink && (
            <>
              <dt>Link</dt>
              <dd>Symbolic link (not followed)</dd>
            </>
          )}
        </dl>
        <div className="actions" role="group" aria-label="Actions">
          {n.kind === 'file' ? (
            <button className="btn btn--primary" onClick={() => on_open_source(target)} disabled={n.isSymlink}>
              View source
            </button>
          ) : (
            <button className="btn btn--primary" onClick={() => focus_node(target)}>
              Explore folder
            </button>
          )}
          <button
            className="btn"
            onClick={() => ask('claude-code', n.path)}
            disabled={missing('claude-code')}
            title={
              missing('claude-code')
                ? 'Claude Code was not found on this computer (see Agent Connections)'
                : 'Open the agent console with a prompt about this; nothing is sent until you press Send'
            }
          >
            Ask Claude Code
          </button>
          <button
            className="btn"
            onClick={() => ask('codex', n.path)}
            disabled={missing('codex')}
            title={
              missing('codex')
                ? 'Codex was not found on this computer (see Agent Connections)'
                : 'Open the agent console with a prompt about this; nothing is sent until you press Send'
            }
          >
            Ask Codex
          </button>
        </div>
      </section>

      <section className="panel panel--grow">
        <header className="panel__head">
          <h2 className="panel__title panel__title--small">Navigator</h2>
          <span className="muted">{f.path || f.name}</span>
        </header>
        {!children.length && f.parent === null && (
          <p className="muted inspector__empty">
            Nothing to show: this folder has no files or folders that Spectra indexes.
          </p>
        )}
        <ul
          className="tree"
          role="tree"
          aria-label={`Contents of ${f.path || f.name}`}
          hidden={!children.length && f.parent === null}
        >
          {f.parent !== null && (
            <li role="treeitem" aria-selected={false}>
              <button className="tree__item" onClick={() => focus_node(f.parent!)}>
                <span className="tree__up" aria-hidden="true">
                  ↰
                </span>{' '}
                ..
              </button>
            </li>
          )}
          {children.map((c) => {
            const node = model.nodes[c];
            return (
              <li
                key={node.id}
                role="treeitem"
                className="tree__row"
                aria-selected={c === selected}
                aria-expanded={node.kind === 'dir' ? expanded.has(c) : undefined}
              >
                <button
                  className={`tree__item${c === selected ? ' is-selected' : ''}`}
                  onClick={() => (node.kind === 'dir' ? focus_node(c) : (select(c), focus_node(c)))}
                  onDoubleClick={() => node.kind === 'file' && on_open_source(c)}
                  data-ctx
                  onContextMenu={(e) => {
                    select(c);
                    open_from_event(e, node.path || node.name, node_menu(c));
                  }}
                >
                  <span className={`dot dot--${node.kind}`} aria-hidden="true" />
                  <span className="tree__name">{node.name}</span>
                  {node.change && <span className={`badge badge--${node.change}`}>{node.change[0].toUpperCase()}</span>}
                  {node.kind === 'dir' && <span className="muted">{node.files}</span>}
                </button>
                {node.kind === 'dir' && (
                  <button
                    className={`tree__expand${expanded.has(c) ? ' is-on' : ''}`}
                    onClick={() => toggle_expanded(c)}
                    aria-label={`${expanded.has(c) ? 'Hide' : 'Show'} the stars inside ${node.name}`}
                    title={expanded.has(c) ? 'Hide contents in space' : 'Show contents in space'}
                  >
                    {expanded.has(c) ? '◉' : '○'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </aside>
  );
}
