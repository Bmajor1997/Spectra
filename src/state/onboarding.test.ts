import { describe, expect, it } from 'vitest';
import { FRESH, STEPS, completed, initial, opensOnStart, parseProgress, resumeAt, useOnboarding } from './onboarding';

describe('onboarding progress', () => {
  it('has the seven steps of the brief, in order', () => {
    expect(STEPS).toEqual(['welcome', 'agents', 'guardian', 'repository', 'preferences', 'assignment', 'enter']);
  });

  it('parses stored progress and starts again when it is malformed', () => {
    expect(parseProgress(null)).toEqual(FRESH);
    expect(parseProgress('{bad')).toEqual(FRESH);
    const p = parseProgress(
      JSON.stringify({
        at: 'guardian',
        marks: { welcome: 'done', agents: 'skipped', x: 'done', guardian: 1 },
        paused: true,
      }),
    );
    expect(p).toEqual({ at: 'guardian', marks: { welcome: 'done', agents: 'skipped' }, finished: false, paused: true });
    expect(parseProgress(JSON.stringify({ at: 'nowhere' })).at).toBe('welcome');
  });

  it('resumes at the first step neither done nor skipped', () => {
    expect(resumeAt(FRESH)).toBe('welcome');
    expect(resumeAt({ ...FRESH, marks: { welcome: 'done', agents: 'skipped', repository: 'done' } })).toBe('guardian');
    expect(resumeAt({ ...FRESH, marks: Object.fromEntries(STEPS.map((s) => [s, 'done'])) })).toBe('enter');
    expect(completed({ ...FRESH, marks: { welcome: 'done', agents: 'skipped' } })).toBe(2);
  });

  it('does not interrupt someone who used Spectra before the guide existed', () => {
    expect(opensOnStart(initial(null, false))).toBe(true);
    expect(initial(null, true)).toEqual({ ...FRESH, paused: true });
    expect(initial(JSON.stringify({ at: 'agents' }), true).paused).toBe(false);
  });

  it('opens by itself only on a first or unfinished, unpaused start', () => {
    expect(opensOnStart(FRESH)).toBe(true);
    expect(opensOnStart({ ...FRESH, paused: true })).toBe(false);
    expect(opensOnStart({ ...FRESH, finished: true })).toBe(false);
  });

  it('keeps a real done, pauses and resumes where it left off', () => {
    const s = useOnboarding.getState();
    s.restart();
    s.mark('welcome', 'done');
    s.mark('welcome', 'skipped');
    expect(useOnboarding.getState().marks.welcome).toBe('done');
    s.mark('agents', 'skipped');
    s.mark('agents', 'done');
    expect(useOnboarding.getState().marks.agents).toBe('done');
    s.pause();
    expect(useOnboarding.getState()).toMatchObject({ open: false, paused: true });
    s.show();
    expect(useOnboarding.getState()).toMatchObject({ open: true, paused: false, at: 'guardian' });
    s.finish();
    expect(useOnboarding.getState()).toMatchObject({ open: false, finished: true });
    expect(useOnboarding.getState().marks.enter).toBe('done');
  });
});
