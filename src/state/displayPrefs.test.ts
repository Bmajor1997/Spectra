import { describe, expect, it } from 'vitest';
import { read_display_prefs } from './displayPrefs';

describe('read_display_prefs', () => {
  it('reads the saved settings', () => {
    expect(read_display_prefs('{"highContrast":true,"reducedMotion":false}', true)).toEqual({
      highContrast: true,
      reducedMotion: false,
    });
  });
  it('falls back to the system for motion and to normal contrast', () => {
    expect(read_display_prefs(null, true)).toEqual({ highContrast: false, reducedMotion: true });
    expect(read_display_prefs('not json', false)).toEqual({ highContrast: false, reducedMotion: false });
    expect(read_display_prefs('{"highContrast":"yes"}', false)).toEqual({ highContrast: false, reducedMotion: false });
  });
});
