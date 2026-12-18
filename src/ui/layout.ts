/**
 * Workspace column layout: 3D stage | source panel (optional) | inspector.
 *
 * The user sets preferred widths by dragging splitters; this resolves them
 * against the actual window width so the stage always stays usable and no
 * column overflows the window (small displays, high DPI scaling).
 */

export interface PanelPrefs {
  inspectorWidth: number;
  inspectorCollapsed: boolean;
  sourceWidth: number;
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
} as const;

export const DEFAULT_PANELS: PanelPrefs = { inspectorWidth: 300, inspectorCollapsed: false, sourceWidth: 560 };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function resolveColumns(viewport: number, prefs: PanelPrefs, sourceOpen: boolean): Columns {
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
    if (room() < LIMITS.stageMin && inspector) inspector = Math.max(LIMITS.inspectorMin, inspector - (LIMITS.stageMin - room()));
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

/** CSS grid-template-columns for resolved columns (splitters included). */
export function gridTemplate(c: Columns): string {
  const cols = [`minmax(0, 1fr)`];
  if (c.source) cols.push(`${LIMITS.splitter}px`, `${c.source}px`);
  if (c.inspector) cols.push(`${LIMITS.splitter}px`, `${c.inspector}px`);
  return cols.join(' ');
}

/** One row up to three, then two rows, then scroll four columns. */
export function sourceColumns(count: number) {
  return count <= 3 ? Math.max(1, count) : Math.min(4, Math.ceil(count / 2));
}
