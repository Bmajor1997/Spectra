import { create } from 'zustand';

/**
 * Guided onboarding (master brief §33). Progress is kept on this device so an
 * incomplete setup can be resumed. A step is "done" when what it checks is
 * true (an agent found, a repository open, an assignment created) or when the
 * developer chose to skip it; skipping is recorded as such and never shown as
 * done.
 */
export const STEPS = ['welcome', 'agents', 'guardian', 'repository', 'preferences', 'assignment', 'enter'] as const;
export type Step = (typeof STEPS)[number];
type Mark = 'done' | 'skipped';

export const STEP_TITLE: Record<Step, string> = {
  welcome: 'Welcome to Spectra',
  agents: 'Connect Claude Code and Codex',
  guardian: 'Verify Guardian and isolation',
  repository: 'Open an authorized repository',
  preferences: 'Configure workspace preferences',
  assignment: 'Create an initial assignment',
  enter: 'Enter the development workspace',
};

export interface Progress {
  /** The step shown last. */
  at: Step;
  marks: Partial<Record<Step, Mark>>;
  /** The developer finished the guide. */
  finished: boolean;
  /** Closed with "Continue later": not shown on start, but resumable. */
  paused: boolean;
}

const KEY = 'spectra.onboarding.v1';
export const FRESH: Progress = { at: 'welcome', marks: {}, finished: false, paused: false };

/** Validate stored progress; anything malformed starts again. */
export function parse_progress(raw: string | null): Progress {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<Progress> | null;
    if (!v || typeof v !== 'object') return FRESH;
    const marks: Progress['marks'] = {};
    for (const s of STEPS) {
      const m = (v.marks as Record<string, unknown> | undefined)?.[s];
      if (m === 'done' || m === 'skipped') marks[s] = m;
    }
    return {
      at: STEPS.includes(v.at as Step) ? (v.at as Step) : 'welcome',
      marks,
      finished: v.finished === true,
      paused: v.paused === true,
    };
  } catch {
    return FRESH;
  }
}

/** Where resuming starts: the first step neither done nor skipped (or the last). */
export function resume_at(p: Progress): Step {
  return STEPS.find((s) => !p.marks[s]) ?? 'enter';
}

/** Steps marked done or skipped, of all of them. */
export const completed = (p: Progress) => STEPS.filter((s) => p.marks[s]).length;

/** Whether the guide opens by itself on start: first run, or unfinished and not paused. */
export const opens_on_start = (p: Progress) => !p.finished && !p.paused;

/**
 * Someone who used Spectra before the guide existed (workspace preferences are
 * already stored) is not interrupted: the guide starts paused, still resumable.
 */
export function initial(stored: string | null, usedBefore: boolean): Progress {
  return stored === null && usedBefore ? { ...FRESH, paused: true } : parse_progress(stored);
}

function load(): Progress {
  try {
    const ls = globalThis.localStorage;
    return initial(ls?.getItem(KEY) ?? null, ls?.getItem('spectra.shell.v1') != null);
  } catch {
    return FRESH;
  }
}

interface OnboardingState extends Progress {
  open: boolean;
  show(step?: Step): void;
  go(step: Step): void;
  mark(step: Step, mark: Mark): void;
  /** Close and remember to resume later. */
  pause(): void;
  finish(): void;
  restart(): void;
}

export const useOnboarding = create<OnboardingState>((set, get) => {
  const initial = load();
  const save = () => {
    const { at, marks, finished, paused } = get();
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify({ at, marks, finished, paused }));
    } catch {
      // Storage unavailable: progress lasts for this launch.
    }
  };
  const update = (p: Partial<OnboardingState>) => {
    set(p);
    save();
  };
  return {
    ...initial,
    open: opens_on_start(initial),
    show: (step) => update({ open: true, paused: false, at: step ?? resume_at(get()) }),
    go: (at) => update({ at }),
    // A real "done" is never downgraded to "skipped".
    mark: (step, m) => {
      if (get().marks[step] === 'done' && m === 'skipped') return;
      update({ marks: { ...get().marks, [step]: m } });
    },
    pause: () => update({ open: false, paused: true }),
    finish: () => update({ open: false, finished: true, paused: false, marks: { ...get().marks, enter: 'done' } }),
    restart: () => update({ ...FRESH, open: true }),
  };
});
