import { describe, expect, it } from 'vitest';
import { displayLabel, nextDisplay, panelLabel } from './panels';

describe('panels', () => {
  it('cycles through displays and starts at the first when the window is on none', () => {
    expect(nextDisplay(0, 1)).toBeNull();
    expect(nextDisplay(0, 2)).toBe(1);
    expect(nextDisplay(1, 2)).toBe(0);
    expect(nextDisplay(null, 3)).toBe(0);
  });

  it('labels displays with their number, size, scaling and whether primary', () => {
    const d = { name: 'HDMI-1', x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true };
    expect(displayLabel(d, 0)).toBe('1 · HDMI-1 · 1920×1080 · primary');
    expect(displayLabel({ ...d, scale: 1.5, primary: false }, 1)).toBe('2 · HDMI-1 · 1920×1080 at 150%');
  });

  it('names panel windows as the native side does', () => {
    expect(panelLabel('timeline')).toBe('panel-timeline');
    expect(panelLabel('security')).toBe('panel-security');
  });
});
