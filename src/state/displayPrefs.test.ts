import { describe, expect, it } from 'vitest';
import { readDisplayPrefs } from './displayPrefs';

describe('readDisplayPrefs', () => {
  it('reads the saved settings', () => {
    expect(readDisplayPrefs('{"highContrast":true,"reducedMotion":false}', true)).toEqual({
      highContrast: true,
      reducedMotion: false,
    });
  });
  it('falls back to the system for motion and to normal contrast', () => {
    expect(readDisplayPrefs(null, true)).toEqual({ highContrast: false, reducedMotion: true });
    expect(readDisplayPrefs('not json', false)).toEqual({ highContrast: false, reducedMotion: false });
    expect(readDisplayPrefs('{"highContrast":"yes"}', false)).toEqual({ highContrast: false, reducedMotion: false });
  });
});
