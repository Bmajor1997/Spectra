# Guided onboarding

A seven-step setup guide (master brief §33). It opens by itself on a first
start and can be resumed at any time from **Setup guide** on the start screen
or in View settings.

![The Guardian step, showing enforced isolation against monitoring only and what this computer has](media/onboarding-guardian.png)

## Steps

Each step checks real state. The guide never installs software, changes an
agent's configuration or changes Guardian policy: those stay on their own
pages, behind their own confirmations.

| Step | What it checks or offers | Done when |
|---|---|---|
| 1. Welcome to Spectra | What Spectra is and does not do (no credentials read, no private reasoning shown) | Continue |
| 2. Connect Claude Code and Codex | Whether each CLI is on PATH, found without running it, with install guidance for a missing one. **Only one is needed**; sign-in is checked when a run starts | Either agent is found; can be skipped |
| 3. Verify Guardian and isolation | Explains **enforced isolation** (the offline profile's bubblewrap sandbox, opt-in Docker controlled tasks) against **monitoring only** (approved, recorded and stoppable, but not contained). Shows whether the offline profile exists on this computer | Continue |
| 4. Open an authorized repository | Opens the folder picker | A repository is open; can be skipped |
| 5. Configure workspace preferences | Layout (Ambient, Workspace, Focus, Compact), reduced motion, high contrast, desktop notifications. These are the real settings, changed live | Continue |
| 6. Create an initial assignment | Reads the open repository's Assignment Board. **Open the Assignment Board** pauses the guide and goes to Mission Control | The board has an assignment; can be skipped |
| 7. Enter the development workspace | A summary that marks each step done, skipped or not done | Enter the workspace (Live Explorer) |

A skipped step is shown as skipped, never as done. A step that was done stays
done even if it is skipped later.

## Resuming

- Progress (current step, done and skipped steps, finished or paused) is kept on this device.
- **Continue later** or Escape pauses the guide; it does not open by itself again.
- **Setup guide** shows "Resume setup (N of 7)" and opens at the first step not yet done or skipped.
- Anyone who used Spectra before the guide existed (their workspace preferences
  are already stored) is not interrupted: the guide starts paused and stays available.

## Accessibility

- The guide is a modal dialog labelled by its step title, and focus moves to that title on each step.
- Tab and Shift+Tab stay inside the dialog, and Escape pauses it.
- Keys pressed in the guide do not reach the app's global shortcuts.
- The step list is a navigation landmark with `aria-current="step"`, and each step's state is announced ("done", "skipped").
- All choices are native radio buttons and checkboxes.
- Below 760 px the step list is hidden and the steps are followed with Continue and Back.

## Verification

- `onboarding.test.ts` covers:
  - the seven steps in order;
  - parsing of stored progress;
  - where resuming starts;
  - auto-open rules, including not interrupting existing users;
  - a real done never being downgraded to skipped;
  - pause, resume and finish.
- Browser smoke (`e2e/smoke.mjs`, run in CI): a fresh profile opens the guide, and Continue later closes it.
- Browser, with Playwright:
  - focus starts on the step title;
  - 25 Tabs and a Shift+Tab stay inside the dialog;
  - Escape closes it, and it stays closed after a reload.
- Linux desktop under Xvfb:
  - an existing profile was not interrupted;
  - Resume setup opened from View settings;
  - steps 2, 4 and 6 were ticked from real state (both stub CLIs found, repository open, 4 assignments);
  - step 3 showed the offline profile as available;
  - step 5 showed the live layout settings;
  - jumping past step 5 left it "not done";
  - finishing opened Live Explorer;
  - Escape paused the guide.
- Not checked:
  - the agents step with no CLI installed;
  - the repository step's picker on a fresh start in the desktop app;
  - screen-reader output;
  - Windows and macOS.
