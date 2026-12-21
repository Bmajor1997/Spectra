import { useEffect } from 'react';
import { create } from 'zustand';
import { bridge } from '../bridge';
import { useAgents } from '../state/agents';

const KEY = 'spectra.onboarding.v1';

function seen(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done';
  } catch {
    return false;
  }
}

/** Whether the getting-started card is shown (first run, or reopened from View settings). */
export const useOnboarding = create<{ open: boolean; step: number; setStep(step: number): void; show(): void; dismiss(): void }>((set) => ({
  open: !seen(),
  step: 0,
  setStep: (step) => set({ step }),
  // Reopening always starts from the first step.
  show: () => set({ open: true, step: 0 }),
  dismiss: () => {
    try {
      localStorage.setItem(KEY, 'done');
    } catch {
      /* shown again next launch */
    }
    set({ open: false });
  },
}));

const found = (v: boolean | undefined) => (v === undefined ? 'checking…' : v ? 'found' : 'not found');

/**
 * A short, dismissible getting-started card. Every statement is about what
 * this build does; agent status comes from the real availability check.
 */
export function Onboarding() {
  const open = useOnboarding((s) => s.open);
  const dismiss = useOnboarding((s) => s.dismiss);
  const availability = useAgents((s) => s.availability);
  const refresh = useAgents((s) => s.refreshAvailability);
  const step = useOnboarding((s) => s.step);
  const setStep = useOnboarding((s) => s.setStep);
  useEffect(() => {
    if (open && bridge.canRunAgents && availability === null) void refresh();
  }, [open, availability, refresh]);
  if (!open) return null;
  const agent = (id: 'claude-code' | 'codex') => availability?.find((a) => a.agent === id)?.found;

  const steps = [
    {
      title: 'Explore the repository',
      body: (
        <ul>
          <li>Each star is a file or folder from this repository. Click a folder star to open it, a file star to read it.</li>
          <li>
            <kbd>/</kbd> searches, <kbd>Home</kbd> returns to the overview, <kbd>Alt</kbd>+<kbd>←</kbd> goes back.
          </li>
          <li>Amber marks uncommitted changes; comets show files an agent actually touched.</li>
        </ul>
      ),
    },
    {
      title: 'Work with agents',
      body: bridge.canRunAgents ? (
        <ul>
          <li>
            Claude Code: {found(availability === null ? undefined : agent('claude-code'))} · Codex:{' '}
            {found(availability === null ? undefined : agent('codex'))}
          </li>
          <li>Spectra runs the command-line tools you installed, with your own sign-in and settings. It adds no overrides.</li>
          <li>Open Agents in the status bar, choose an agent and send a request. You see what it reports doing, not its reasoning.</li>
        </ul>
      ) : (
        <ul>
          <li>Agent runs need the Spectra desktop app. This browser view only shows the repository.</li>
        </ul>
      ),
    },
    {
      title: 'Stay in control',
      body: (
        <ul>
          <li>Guardian asks for native approval before managed launches, handoffs, saves and Git writes.</li>
          <li>
            Its offline profile (no network or host files) exists on Linux only. Monitored sessions are not sandboxed: they can use your
            files, network and account.
          </li>
          <li>In the desktop app, Stop all agents stays in the status bar. Nothing is pushed or merged automatically.</li>
        </ul>
      ),
    },
  ];
  const last = step === steps.length - 1;
  return (
    // Keys pressed on the card's buttons (Enter, Backspace…) must not also drive the scene.
    <section className="onboarding" aria-label="Getting started" onKeyDown={(e) => e.stopPropagation()}>
      <header className="onboarding__head">
        <span className="onboarding__count">
          Getting started · {step + 1}/{steps.length}
        </span>
        <button className="icon-btn" onClick={dismiss} aria-label="Close getting started">
          ×
        </button>
      </header>
      <h2 className="onboarding__title">{steps[step].title}</h2>
      <div className="onboarding__body">{steps[step].body}</div>
      <footer className="onboarding__actions">
        {step > 0 && (
          <button className="btn btn--ghost" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
        <span className="spacer" />
        <button className="btn btn--primary" onClick={() => (last ? dismiss() : setStep(step + 1))}>
          {last ? 'Done' : 'Next'}
        </button>
      </footer>
    </section>
  );
}
