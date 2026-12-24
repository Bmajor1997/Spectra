/**
 * Workspace column layout: 3D stage | source panel (optional) | inspector.
 *
 * The user sets preferred widths by dragging splitters; this resolves them
 * against the actual window width so the stage always stays usable and no
 * column overflows the window (small displays, high DPI scaling).
 */

/** Where a stage panel (agent console, Problems) sits: floating over the view, or docked to an edge. */
export type Dock = 'float' | 'left' | 'right' | 'bottom';
export const DOCKS: readonly Dock[] = ['float', 'left', 'right', 'bottom'];
export const DOCK_LABEL: Record<Dock, string> = {
  float: 'Floating',
  left: 'Docked left',
  right: 'Docked right',
  bottom: 'Docked bottom',
};

export interface PanelPrefs {
  inspectorWidth: number;
  inspectorCollapsed: boolean;
  sourceWidth: number;
  /** The inspector column's side of the workspace. */
  inspectorSide: 'left' | 'right';
  consoleDock: Dock;
  problemsDock: Dock;
  /** Width of the left and right stage docks, and height of the bottom dock. */
  sideDock: number;
  bottomDock: number;
}

export interface Columns {
  stage: number;
  source: number; // 0 when closed
  inspector: number; // 0 when collapsed or squeezed out
  /** True when the inspector would fit the user's choice but was hidden for room. */
  inspectorAutoHidden: boolean;
}

export const LIMITS = {
  stageMin: 260,
  sourceMin: 300,
  inspectorMin: 220,
  inspectorMax: 520,
  splitter: 6,
  stageMinHeight: 160,
  dockMin: 220,
  bottomDockMin: 180,
} as const;

export const DEFAULT_PANELS: PanelPrefs = {
  inspectorWidth: 300,
  inspectorCollapsed: false,
  sourceWidth: 560,
  inspectorSide: 'right',
  consoleDock: 'float',
  problemsDock: 'float',
  sideDock: 420,
  bottomDock: 360,
};

const number_or = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const is_dock = (v: unknown): v is Dock => typeof v === 'string' && (DOCKS as readonly string[]).includes(v);

/** Saved panel preferences, with anything missing or invalid at its default. */
export function parse_panels(v: unknown): PanelPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const d = DEFAULT_PANELS;
  return {
    inspectorWidth: number_or(o.inspectorWidth, d.inspectorWidth),
    inspectorCollapsed: typeof o.inspectorCollapsed === 'boolean' ? o.inspectorCollapsed : d.inspectorCollapsed,
    sourceWidth: number_or(o.sourceWidth, d.sourceWidth),
    inspectorSide: o.inspectorSide === 'left' ? 'left' : 'right',
    consoleDock: is_dock(o.consoleDock) ? o.consoleDock : d.consoleDock,
    problemsDock: is_dock(o.problemsDock) ? o.problemsDock : d.problemsDock,
    sideDock: number_or(o.sideDock, d.sideDock),
    bottomDock: number_or(o.bottomDock, d.bottomDock),
  };
}

export interface DockSizes {
  left: number;
  right: number;
  bottom: number;
}

/**
 * Sizes of the stage's docks for the panels docked in them, fitted so the 3D
 * view keeps at least its minimum (a dock that would not fit is shrunk, never
 * below its own minimum).
 */
export function dock_sizes(stageW: number, stageH: number, prefs: PanelPrefs, docked: Dock[]): DockSizes {
  const has = (d: Dock) => docked.includes(d);
  const side = clamp(prefs.sideDock, LIMITS.dockMin, Math.max(LIMITS.dockMin, stageW));
  let left = has('left') ? side : 0;
  let right = has('right') ? side : 0;
  const over = left + right - Math.max(0, stageW - LIMITS.stageMin);
  if (over > 0) {
    const n = (left ? 1 : 0) + (right ? 1 : 0);
    if (left) left = Math.max(LIMITS.dockMin, left - over / n);
    if (right) right = Math.max(LIMITS.dockMin, right - over / n);
  }
  const bottom = has('bottom')
    ? clamp(prefs.bottomDock, LIMITS.bottomDockMin, Math.max(LIMITS.bottomDockMin, stageH - LIMITS.stageMinHeight))
    : 0;
  return { left: Math.round(left), right: Math.round(right), bottom: Math.round(bottom) };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function resolve_columns(viewport: number, prefs: PanelPrefs, sourceOpen: boolean): Columns {
  const width = Math.max(0, Math.floor(viewport));
  let inspector = prefs.inspectorCollapsed ? 0 : clamp(prefs.inspectorWidth, LIMITS.inspectorMin, LIMITS.inspectorMax);
  let source = sourceOpen ? Math.max(LIMITS.sourceMin, prefs.sourceWidth) : 0;
  const splitters = (inspector ? LIMITS.splitter : 0) + (source ? LIMITS.splitter : 0);
  let inspectorAutoHidden = false;

  const room = () => width - splitters - inspector - source;
  if (room() < LIMITS.stageMin) {
    // 1. Shrink the source panel towards its minimum.
    if (source) source = Math.max(LIMITS.sourceMin, source - (LIMITS.stageMin - room()));
    // 2. Shrink the inspector towards its minimum.
    if (room() < LIMITS.stageMin && inspector)
      inspector = Math.max(LIMITS.inspectorMin, inspector - (LIMITS.stageMin - room()));
    // 3. Hide the inspector entirely (it can be reopened over the stage).
    if (room() < LIMITS.stageMin && inspector) {
      inspector = 0;
      inspectorAutoHidden = true;
    }
  }
  const usedSplitters = (inspector ? LIMITS.splitter : 0) + (source ? LIMITS.splitter : 0);
  let stage = width - usedSplitters - inspector - source;
  if (stage < 0) {
    // Narrower than any sensible layout: give the source what remains.
    source = Math.max(0, source + stage);
    stage = 0;
  }
  return { stage, source, inspector, inspectorAutoHidden };
}

/** CSS grid-template-columns for resolved columns (splitters included), in DOM order. */
export function grid_template(c: Columns, inspectorSide: 'left' | 'right' = 'right'): string {
  const cols: string[] = [];
  if (c.inspector && inspectorSide === 'left') cols.push(`${c.inspector}px`, `${LIMITS.splitter}px`);
  cols.push(`minmax(0, 1fr)`);
  if (c.source) cols.push(`${LIMITS.splitter}px`, `${c.source}px`);
  if (c.inspector && inspectorSide === 'right') cols.push(`${LIMITS.splitter}px`, `${c.inspector}px`);
  return cols.join(' ');
}

/** One row up to three, then two rows, then scroll four columns. */
export function source_columns(count: number) {
  return count <= 3 ? Math.max(1, count) : Math.min(4, Math.ceil(count / 2));
}
