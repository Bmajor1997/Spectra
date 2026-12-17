import { describe, expect, it } from 'vitest';
import { OPERATING, isOperating, surfaces } from './operating';

describe('operating modes', () => {
  it('Workspace shows every surface; Ambient and Compact keep the interface minimal', () => {
    expect(Object.values(surfaces('workspace')).filter(Boolean)).toHaveLength(5);
    for (const op of ['ambient', 'compact'] as const) {
      const s = surfaces(op);
      expect([s.inspector, s.source, s.overlays, s.topbarTools, s.statusDetails]).toEqual([false, false, false, false, false]);
    }
    expect(surfaces('compact').ticker).toBe(true);
  });

  it('Focus puts source, agents and diagnostics first', () => {
    const s = surfaces('focus');
    expect([s.source, s.overlays, s.inspector]).toEqual([true, true, false]);
  });

  it('only known modes are accepted from storage', () => {
    expect(OPERATING.map((o) => o.id).every(isOperating)).toBe(true);
    expect(isOperating('fullscreen')).toBe(false);
    expect(isOperating(undefined)).toBe(false);
  });
});
