import { describe, expect, it } from 'vitest';
import { OPERATING, is_operating, surfaces } from './operating';

describe('operating modes', () => {
  it('Workspace shows every surface; Ambient and Compact keep the interface minimal', () => {
    expect(Object.values(surfaces('workspace')).filter(Boolean)).toHaveLength(6);
    for (const op of ['ambient', 'compact'] as const) {
      const s = surfaces(op);
      expect([s.inspector, s.source, s.overlays, s.topbarTools, s.statusDetails]).toEqual([false, false, false, false, false]);
    }
    expect(surfaces('compact').ticker).toBe(true);
  });

  it('the workspace sidebar shows in Workspace and Focus only', () => {
    expect((['workspace', 'focus', 'ambient', 'compact'] as const).map((op) => surfaces(op).navigation)).toEqual([true, true, false, false]);
  });

  it('Focus puts source, agents and diagnostics first', () => {
    const s = surfaces('focus');
    expect([s.source, s.overlays, s.inspector]).toEqual([true, true, false]);
  });

  it('only known modes are accepted from storage', () => {
    expect(OPERATING.map((o) => o.id).every(is_operating)).toBe(true);
    expect(is_operating('fullscreen')).toBe(false);
    expect(is_operating(undefined)).toBe(false);
  });
});
