/** Where the app keeps its preferences (see store.ts). */
export const PREF_KEY = 'spectra.preferences.v1';

/** The display preferences a window outside the main one should follow. */
export function read_display_prefs(
  raw: string | null,
  systemReduced: boolean,
): { highContrast: boolean; reducedMotion: boolean } {
  let saved: { highContrast?: unknown; reducedMotion?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (parsed && typeof parsed === 'object') saved = parsed;
  } catch {
    // Unreadable preferences: fall back to the defaults below.
  }
  return {
    highContrast: saved.highContrast === true,
    reducedMotion: typeof saved.reducedMotion === 'boolean' ? saved.reducedMotion : systemReduced,
  };
}

/**
 * Apply the in-app high contrast and reduced motion settings to this window
 * (detached panels, Guardian's window) and follow changes made in the main
 * window while it is open.
 */
export function follow_display_prefs() {
  const apply = () => {
    const systemReduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const p = read_display_prefs(localStorage.getItem(PREF_KEY), systemReduced);
    document.documentElement.classList.toggle('hc', p.highContrast);
    document.documentElement.classList.toggle('reduce-motion', p.reducedMotion);
  };
  apply();
  window.addEventListener('storage', (e) => {
    if (e.key === PREF_KEY || e.key === null) apply();
  });
}
