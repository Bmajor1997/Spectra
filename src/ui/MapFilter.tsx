import { FILTERS, type MapFilter } from '../scene/lens';
import type { SceneModel } from '../scene/model';
import { filter_risks, read_protection, useLens, useMapFilter, useOpenRisks, useProtection, useProtectionError } from '../state/lens';
import { LEVELS } from '../guardian/center';
import { capitalize, counts_text, files_of, count_risks } from '../scene/risks';

const FILTER: Record<MapFilter, { label: string; hint: string }> = {
  all: { label: 'Everything', hint: 'The whole repository' },
  changed: {
    label: 'Changed',
    hint: 'Only files with uncommitted changes, and the folders they are in',
  },
  risks: {
    label: 'Risks',
    hint: 'Only files with open security risks, and the folders they are in',
  },
  agents: {
    label: 'Agents',
    hint: 'Only files agents went to in their latest run, and the folders they are in',
  },
};

/** What the map and its list are filtered to, until it is changed back or another repository opens. */
export function FilterSwitch() {
  const filter = useLens((s) => s.filter);
  const set_filter = useLens((s) => s.set_filter);
  const level = useLens((s) => s.level);
  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="Show on the map">
        <span className="segmented__caption" aria-hidden="true">
          Show
        </span>
        {FILTERS.map((f) => (
          <button
            key={f}
            role="radio"
            aria-checked={f === filter}
            className={`segmented__btn${f === filter ? ' is-on' : ''}`}
            title={FILTER[f].hint}
            onClick={() => set_filter(f)}
          >
            {FILTER[f].label}
          </button>
        ))}
      </div>
      {filter === 'risks' && (
        <div className="segmented" role="radiogroup" aria-label="Which risks to show">
          {([null, ...LEVELS] as const).map((l) => (
            <button
              key={l ?? 'all'}
              role="radio"
              aria-checked={l === level}
              className={`segmented__btn${l === level ? ' is-on' : ''}`}
              onClick={() => set_filter('risks', l)}
            >
              {l ? capitalize(l) : 'All'}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Said while Guardian's answer is missing: no marks must not look like no protection. `onMap`: over the map, where
 * it is also announced; Security Policies says the same beside it, and one announcement is enough.
 */
export function ProtectionNote({ model, onMap = false }: { model: SceneModel | null; onMap?: boolean }) {
  const error = useProtectionError(model);
  const reading = useProtection((s) => s.reading);
  if (!model || error === null) return null;
  return (
    <div className={onMap ? 'mapfilter' : undefined} role={onMap ? 'alert' : undefined}>
      Protected files could not be read, so none are marked. Guardian still refuses to save or stage them. ({error}){' '}
      {/* Not disabled while it reads: that would take the focus away from it. */}
      <button className="btn btn--ghost" onClick={() => void read_protection(model)}>
        {reading ? 'Trying again…' : 'Try again'}
      </button>
    </div>
  );
}

/** Said on the map for as long as it is filtered: what is missing is never a surprise. */
export function FilterNote({ model }: { model: SceneModel }) {
  const { filter, files } = useMapFilter(model);
  const { level, only } = useLens();
  const risks = useOpenRisks();
  if (!files) return null;
  // Of the risks, not of the stars: a file that is ignored or gone has a folder in its place on the map.
  const mine = new Set(filter_risks(risks, level, only));
  const risky = new Set([...mine].flatMap(files_of));
  const n = filter === 'risks' ? risky.size : files.filter((i) => model.nodes[i].kind === 'file').length;
  const away = [...risky].filter((p) => !model.byPath.has(p)).length;
  const what = `${n} ${filter === 'changed' ? 'changed ' : ''}${n === 1 ? 'file' : 'files'}`;
  const others = filter === 'risks' ? count_risks(risks.filter((r) => !mine.has(r))) : null;
  const text = files.length
    ? filter === 'risks'
      ? `Showing ${n} ${n === 1 ? 'file' : 'files'} with ${level ? `${level} ` : ''}security risks${only ? ` of those at ${only.name}` : ''}${away ? `, ${away} not on the map: the nearest folder is marked` : ''}${others ? `. Not in it: ${counts_text(others.counts)}` : ''}`
      : `Showing ${what}${filter === 'agents' ? ' agents went to' : ''}`
    : filter === 'risks'
      ? `No ${level ? `${level} ` : ''}security risk with a file is known${only ? ` at ${only.name}` : ''}${others ? `. Others: ${counts_text(others.counts)}` : ''}`
      : filter === 'changed'
        ? 'No changed files to show'
        : 'No agent has been at a file yet';
  return (
    <div className="mapfilter" role="status">
      {text}
      <button className="btn btn--ghost" onClick={() => useLens.getState().set_filter('all')}>
        Show everything
      </button>
    </div>
  );
}
