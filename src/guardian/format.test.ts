import { describe, expect, it } from 'vitest';
import { countdown, RISK } from './format';

describe('guardian window formatting', () => {
  it('counts down in minutes and seconds without going negative', () => {
    expect(countdown(120_000)).toBe('2:00');
    expect(countdown(61_001)).toBe('1:02');
    expect(countdown(-5)).toBe('0:00');
  });
  it('names every risk level in words, not only by colour', () => {
    for (const r of Object.values(RISK)) expect(r.label).toMatch(/risk$/);
  });
});
