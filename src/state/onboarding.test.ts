import { describe, expect, it } from 'vitest';
import { FRESH, STEPS, completed, initial, opens_on_start, parse_progress, resume_at, useOnboarding } from './onboarding';

describe('onboarding progress', () => {
  it('has the seven steps of the brief, in order', () => {
    expect(STEPS).toEqual(['welcome', 'agents', 'guardian', 'repository', 'preferences', 'assignment', 'enter']);
  });

  it('parses stored progress and starts again when it is malformed', () => {
    expect(parse_progress(null)).toEqual(FRESH);
    expect(parse_progress('{bad')).toEqual(FRESH);
    const p = parse_progress(
      JSON.stringify({
        at: 'guardian',
        marks: { welcome: 'done', agents: 'skipped', x: 'done', guardian: 1 },
        paused: true,
      }),
    );
    expect(p).toEqual({ at: 'guardian', marks: { welcome: 'done', agents: 'skipped' }, finished: false, paused: true });
    expect(parse_progress(JSON.stringify({ at: 'nowhere' })).at).toBe('welcome');
  });

  it('resumes at the first step neither done nor skipped', () => {
    expect(resume_at(FRESH)).toBe('welcome');
    expect(resume_at({ ...FRESH, marks: { welcome: 'done', agents: 'skipped', repository: 'done' } })).toBe('guardian');
    expect(resume_at({ ...FRESH, marks: Object.fromEntries(STEPS.map((s) => [s, 'done'])) })).toBe('enter');
    expect(completed({ ...FRESH, marks: { welcome: 'done', agents: 'skipped' } })).toBe(2);
  });

  it('does not interrupt someone who used Spectra before the guide existed', () => {
    expect(opens_on_start(initial(null, false))).toBe(true);
    expect(initial(null, true)).toEqual({ ...FRESH, paused: true });
    expect(initial(JSON.stringify({ at: 'agents' }), true).paused).toBe(false);
  });

  it('opens by itself only on a first or unfinished, unpaused start', () => {
    expect(opens_on_start(FRESH)).toBe(true);
    expect(opens_on_start({ ...FRESH, paused: true })).toBe(false);
    expect(opens_on_start({ ...FRESH, finished: true })).toBe(false);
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
