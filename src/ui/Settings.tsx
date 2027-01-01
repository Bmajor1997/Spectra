import { useState } from 'react';
import { bridge } from '../bridge';
import type { Density } from '../scene/detail';
import { useGenesis } from '../state/genesis';
import { useShell, type Workspace } from '../state/shell';
import { useSpectra } from '../state/store';
import { HistoryControls } from './HistoryControls';
import { open_guardian } from './menus';
import { NotificationPrefs } from './NotificationPrefs';
import { SetupGuideButton } from './Onboarding';
import { ShortcutList } from './ShortcutsDialog';
import { WindowBehaviorSettings } from './WindowBehavior';
import { DisplaySettings } from './DisplaySettings';
import { LayoutSettings } from './LayoutSettings';
import { UpdateSettings } from './UpdateSettings';

const DENSITIES: { id: Density; label: string }[] = [
  { id: 'sparse', label: 'Sparse' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'dense', label: 'Dense' },
];

type Section =
  | 'general'
  | 'map'
  | 'motion'
  | 'layout'
  | 'notifications'
  | 'history'
  | 'agents'
  | 'shortcuts'
  | 'windows'
  | 'updates';
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'map', label: 'Map' },
  { id: 'motion', label: 'Motion and contrast' },
  { id: 'layout', label: 'Layout' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'history', label: 'History' },
  { id: 'agents', label: 'Agents and Guardian' },
  { id: 'shortcuts', label: 'Keyboard shortcuts' },
  { id: 'windows', label: 'Windows and displays' },
  { id: 'updates', label: 'Updates' },
];

/** What is kept on this device about the open repository, and deleting it. */
function HistorySettings({ repoId }: { repoId: string }) {
  const [said, say] = useState<string | null>(null);
  const saving = useGenesis((s) => s.repos[repoId]?.overview?.saving);
  return (
    <>
      <h3 className="settings__h">Conversations</h3>
      <HistoryControls repoId={repoId} />
      <h3 className="settings__h">File changes</h3>
      <p className="muted">
        {saving
          ? 'Changes and file versions are saved on this device, readable by your account only.'
          : 'Kept in memory for this launch only.'}
      </p>
      <button
        className="btn"
        disabled={!saving}
        onClick={() => void useGenesis.getState().clear(repoId).then(say)}
      >
        Clear file change history…
      </button>
      <h3 className="settings__h">Timeline</h3>
      <p className="muted">
        What happened in this repository, kept on this device. Deleting it leaves Guardian&apos;s sealed audit journal and
        the repository&apos;s commits as they are.
      </p>
      <button
        className="btn"
        onClick={() =>
          void bridge.clear_timeline(repoId).then(
            (done) => say(done ? 'The timeline was deleted.' : null),
            (e: unknown) => say(`Not deleted: ${String(e)}`),
          )
        }
      >
        Delete timeline…
      </button>
      {said && <p role="status">{said}</p>}
    </>
  );
}

/** View settings: a popover, or (`sheet`, the new layout) the same settings one section at a time. */
export function Settings({ on_close, sheet = false }: { on_close: () => void; sheet?: boolean }) {
  const prefs = useSpectra((s) => s.prefs);
  const set = useSpectra((s) => s.set_prefs);
  const views = useShell((s) => s.views);
  const set_views = useShell((s) => s.set_views);
  const [section, set_section] = useState<Section>('general');
  const repoId = useSpectra((s) => s.repoId);
  const leave = (go: () => void) => {
    on_close();
    go();
  };
  const shows = (s: Section) => !sheet || s === section;
  // This build cannot update itself, or has no window of its own: say so rather than show an empty section.
  const native = bridge.kind === 'tauri';
  return (
    <div
      className={`settings${sheet ? ' settings--sheet' : ''}`}
      role="dialog"
      aria-label={sheet ? 'Settings' : 'View settings'}
      aria-modal="false"
    >
      <div className="panel__head">
        <h2 className="panel__title panel__title--small">{sheet ? 'Settings' : 'View'}</h2>
        <button className="icon-btn" onClick={on_close} aria-label="Close settings">
          ×
        </button>
      </div>
      {sheet && (
        <nav className="settings__nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              className="viewbar__tab"
              aria-current={s.id === section ? 'page' : undefined}
              onClick={() => set_section(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
      )}
      <div className="settings__body">
        {bridge.kind !== 'web' && shows('general') && (
          <>
            <SetupGuideButton className="btn btn--ghost settings__guide" on_open={on_close} />
            <label className="field">
              <input type="checkbox" checked={views} onChange={(e) => set_views(e.target.checked)} />
              New layout
            </label>
            <p className="settings__note">
              Four views beside a map that stays on screen. Turn this off for the classic layout; both have everything.
            </p>
          </>
        )}
        {shows('motion') && (
          <>
            <label className="field">
              <input
                type="checkbox"
                checked={prefs.reducedMotion}
                onChange={(e) => set({ reducedMotion: e.target.checked })}
              />
              Reduced motion
            </label>
            <label className="field">
              <input
                type="checkbox"
                checked={prefs.pauseAnimation}
                onChange={(e) => set({ pauseAnimation: e.target.checked })}
              />
              Pause visual animation <span className="muted">(agents keep working)</span>
            </label>
            <label className="field">
              <input type="checkbox" checked={prefs.highContrast} onChange={(e) => set({ highContrast: e.target.checked })} />
              High contrast
            </label>
          </>
        )}
        {shows('map') && (
          <>
            <label className="field">
              <input type="checkbox" checked={prefs.showLabels} onChange={(e) => set({ showLabels: e.target.checked })} />
              Labels
            </label>
            <fieldset className="field field--range field--group">
              <legend>Star density</legend>
              <div className="segmented">
                {DENSITIES.map((d) => (
                  <label key={d.id} className={`segmented__btn${prefs.density === d.id ? ' is-on' : ''}`}>
                    <input
                      type="radio"
                      name="density"
                      className="visually-hidden"
                      checked={prefs.density === d.id}
                      onChange={() => set({ density: d.id })}
                    />
                    {d.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="field field--range">
              Glow intensity
              <input
                type="range"
                min={0.3}
                max={1.6}
                step={0.05}
                value={prefs.glow}
                onChange={(e) => set({ glow: +e.target.value })}
              />
            </label>
            <label className="field field--range">
              Apparent star size
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.05}
                value={prefs.starScale}
                onChange={(e) => set({ starScale: +e.target.value })}
              />
            </label>
          </>
        )}
        {shows('layout') && <LayoutSettings />}
        {/* The classic layout has these on their own pages; here they are in one place too. */}
        {sheet && section === 'notifications' && <NotificationPrefs />}
        {sheet &&
          section === 'history' &&
          (!native ? (
            <p className="muted">History is kept by the Spectra desktop app.</p>
          ) : repoId ? (
            <HistorySettings repoId={repoId} />
          ) : (
            <p className="muted">Open a repository to see what is kept about it.</p>
          ))}
        {sheet && section === 'agents' && (
          <>
            <p>Which agents are found and signed in, and agents started outside Spectra.</p>
            <button className="btn" onClick={() => leave(() => useShell.getState().go('agents' satisfies Workspace))}>
              Open Connections
            </button>
            <p>What agents may do, and the limit on how many run at once.</p>
            <button className="btn" onClick={() => leave(() => open_guardian('Agent Monitoring'))}>
              Open Guardian&apos;s permissions
            </button>
          </>
        )}
        {sheet && section === 'shortcuts' && (
          <div className="settings__keys">
            <ShortcutList />
          </div>
        )}
        {shows('windows') && (
          <>
            <WindowBehaviorSettings />
            <DisplaySettings />
            {sheet && !native && <p className="muted">These need the Spectra desktop app.</p>}
          </>
        )}
        {shows('updates') && (
          <>
            <UpdateSettings />
            {sheet && !native && <p className="muted">Updates need the Spectra desktop app.</p>}
          </>
        )}
      </div>
    </div>
  );
}
