import { describe, expect, it } from 'vitest';
import { DEFAULT_PANELS, dock_sizes, grid_template, LIMITS, parse_panels, resolve_columns, source_columns } from './layout';

const total = (c: ReturnType<typeof resolve_columns>) =>
  c.stage + c.source + c.inspector + (c.source ? LIMITS.splitter : 0) + (c.inspector ? LIMITS.splitter : 0);

describe('workspace columns', () => {
  // Logical widths of the target displays: 1280/1366/1920/2560/3840 at 100–200 % scaling,
  // after the window border, including 1280×720 at 200 % (640 logical).
  const widths = [640, 683, 853, 960, 1024, 1093, 1280, 1366, 1536, 1920, 2560, 3440];

  it('never overflows the window, with or without the source panel', () => {
    for (const w of widths) {
      for (const open of [false, true]) {
        const c = resolve_columns(w, DEFAULT_PANELS, open);
        expect(total(c), `${w} source=${open}`).toBeLessThanOrEqual(w);
        expect(c.stage, `${w} source=${open}`).toBeGreaterThanOrEqual(
          Math.min(LIMITS.stageMin, w - (open ? LIMITS.sourceMin + LIMITS.splitter : 0)),
        );
      }
    }
  });

  it('keeps the user layout on wide windows', () => {
    const c = resolve_columns(1920, { ...DEFAULT_PANELS, inspectorWidth: 360, sourceWidth: 700 }, true);
    expect(c).toMatchObject({ source: 700, inspector: 360, inspectorAutoHidden: false });
  });

  it('shrinks the source panel, then the inspector, then hides the inspector', () => {
    const a = resolve_columns(1100, DEFAULT_PANELS, true);
    expect(a.source).toBeLessThan(DEFAULT_PANELS.sourceWidth);
    expect(a.inspector).toBeGreaterThan(0);
    const b = resolve_columns(700, DEFAULT_PANELS, true);
    expect(b).toMatchObject({ inspector: 0, inspectorAutoHidden: true, source: LIMITS.sourceMin });
  });

  it('respects a collapsed inspector and clamps stored widths', () => {
    expect(resolve_columns(1400, { ...DEFAULT_PANELS, inspectorCollapsed: true }, false)).toMatchObject({
      inspector: 0,
      stage: 1400,
      inspectorAutoHidden: false,
    });
    expect(resolve_columns(2000, { ...DEFAULT_PANELS, inspectorWidth: 5000 }, false).inspector).toBe(
      LIMITS.inspectorMax,
    );
    expect(resolve_columns(2000, { ...DEFAULT_PANELS, inspectorWidth: -4 }, false).inspector).toBe(LIMITS.inspectorMin);
  });
});

it('balances pinned editors and bounds width above eight', () => {
  expect([1, 2, 3, 4, 6, 8, 12].map(source_columns)).toEqual([1, 2, 3, 2, 3, 4, 4]);
});

describe('docking', () => {
  it('repairs saved panel preferences', () => {
    expect(
      parse_panels({ inspectorSide: 'left', consoleDock: 'top', problemsDock: 'right', sideDock: null }),
    ).toMatchObject({
      inspectorSide: 'left',
      consoleDock: 'float',
      problemsDock: 'right',
      sideDock: DEFAULT_PANELS.sideDock,
    });
    expect(parse_panels(undefined)).toEqual(DEFAULT_PANELS);
  });

  it('orders the grid for a left inspector', () => {
    const c = { stage: 800, source: 400, inspector: 300, inspectorAutoHidden: false };
    expect(grid_template(c)).toBe('minmax(0, 1fr) 6px 400px 6px 300px');
    expect(grid_template(c, 'left')).toBe('300px 6px minmax(0, 1fr) 6px 400px');
  });

  it('fits docks so the view keeps its minimum', () => {
    const p = { ...DEFAULT_PANELS, sideDock: 500, bottomDock: 900 };
    expect(dock_sizes(2000, 1000, p, ['left'])).toEqual({ left: 500, right: 0, bottom: 0 });
    const both = dock_sizes(1000, 600, p, ['left', 'right', 'bottom']);
    expect(both.left + both.right).toBeLessThanOrEqual(1000 - LIMITS.stageMin);
    expect(both.bottom).toBe(600 - LIMITS.stageMinHeight);
    expect(dock_sizes(300, 200, p, ['left', 'bottom'])).toEqual({
      left: LIMITS.dockMin,
      right: 0,
      bottom: LIMITS.bottomDockMin,
    });
    expect(dock_sizes(2000, 1000, p, ['float'])).toEqual({ left: 0, right: 0, bottom: 0 });
  });
});
