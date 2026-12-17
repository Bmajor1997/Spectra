/**
 * Operating modes: overall application layouts, distinct from the
 * visualization modes (Universe / Focus / Full detail).
 *
 * A mode only chooses which surfaces are shown. Hidden surfaces stay
 * mounted, so switching never ends agent sessions, never drops unsaved
 * edits and never changes repository state.
 */
export type Operating = 'ambient' | 'workspace' | 'focus' | 'compact';

export const OPERATING: { id: Operating; label: string; hint: string }[] = [
  { id: 'ambient', label: 'Ambient', hint: 'The repository universe with minimal interface' },
  { id: 'workspace', label: 'Workspace', hint: 'Navigation, agents, visualization, source panels and diagnostics' },
  { id: 'focus', label: 'Focus', hint: 'Source, agents and diagnostics first; the inspector steps aside' },
  { id: 'compact', label: 'Compact', hint: 'A small activity monitor to keep beside other applications' },
];

export interface Surfaces {
  inspector: boolean;
  source: boolean;
  /** Agent console and problems overlays. */
  overlays: boolean;
  /** Search, branch chips and the inspector toggle in the top bar. */
  topbarTools: boolean;
  /** Index statistics, frame rate and the visualization-mode switch. */
  statusDetails: boolean;
  /** Recent agent activity strip (compact monitor). */
  ticker: boolean;
}

export function surfaces(op: Operating): Surfaces {
  switch (op) {
    case 'ambient':
      return { inspector: false, source: false, overlays: false, topbarTools: false, statusDetails: false, ticker: false };
    case 'focus':
      return { inspector: false, source: true, overlays: true, topbarTools: true, statusDetails: true, ticker: false };
    case 'compact':
      return { inspector: false, source: false, overlays: false, topbarTools: false, statusDetails: false, ticker: true };
    default:
      return { inspector: true, source: true, overlays: true, topbarTools: true, statusDetails: true, ticker: false };
  }
}

export const isOperating = (v: unknown): v is Operating => OPERATING.some((o) => o.id === v);
