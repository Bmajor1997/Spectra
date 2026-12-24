import type { ReactNode } from 'react';
import { canDetach, PANEL_NAME, usePanels, type PanelKind } from '../state/panels';

/** "Open in its own window", shown only in the desktop app. */
export function DetachButton({ panel, repoId }: { panel: PanelKind; repoId: string }) {
  const detach = usePanels((s) => s.detach);
  if (!canDetach) return null;
  return (
    <button
      className="btn btn--ghost"
      onClick={() => detach(panel, repoId)}
      title="Show this in a separate window you can move to another display"
    >
      Open in its own window
    </button>
  );
}

/**
 * A view that can be detached: while its window is open, the view is shown
 * there and here a notice offers to bring it forward or back.
 */
export function Detached({ panel, repoId, children }: { panel: PanelKind; repoId: string; children: ReactNode }) {
  const open = usePanels((s) => s.open.includes(panel));
  const { detach, attach } = usePanels.getState();
  return (
    <>
      {open ? (
        <div className="detached" role="status">
          <p>{PANEL_NAME[panel]} is open in its own window.</p>
          <div className="detached__actions">
            <button className="btn btn--ghost" onClick={() => detach(panel, repoId)}>
              Show the window
            </button>
            <button className="btn" onClick={() => attach(panel)}>
              Bring it back here
            </button>
          </div>
        </div>
      ) : (
        children
      )}
    </>
  );
}

/** A failed window, display or copy action, until dismissed. */
export function PanelNotice() {
  const error = usePanels((s) => s.error);
  if (!error) return null;
  return (
    <div className="panel-toast" role="alert">
      <span>{error}</span>
      <button className="btn btn--ghost" onClick={() => usePanels.setState({ error: null })} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
