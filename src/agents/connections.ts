import type { AgentConnection, AgentConnections, AgentKind } from '../bridge';

type Tone = 'ok' | 'warning' | 'error' | 'neutral';

export interface Fact {
  label: string;
  value: string;
  tone: Tone;
}

/** How Spectra launches each CLI. These are the arguments it passes, not a check of the installed version. */
export const LAUNCH: Record<AgentKind, { events: string; resume: string; readOnly: string; edit: string }> = {
  'claude-code': {
    events: 'claude -p --output-format stream-json --verbose',
    resume: '--resume <session id>',
    readOnly: '--permission-mode plan',
    edit: '--permission-mode acceptEdits',
  },
  codex: {
    events: 'codex exec --experimental-json --cd <repository>',
    resume: 'resume <session id> -',
    readOnly: '--sandbox read-only',
    edit: '--sandbox workspace-write',
  },
};

const INSTALL: Record<AgentKind, { install: string; signIn: string }> = {
  'claude-code': {
    install: 'npm install -g @anthropic-ai/claude-code',
    signIn: 'Run `claude` once in a terminal and complete its sign-in.',
  },
  codex: {
    install: 'npm install -g @openai/codex',
    signIn: 'Run `codex login` in a terminal.',
  },
};

/** The rows shown for one CLI. Every value comes from the native check; nothing is assumed. */
export function connection_facts(c: AgentConnection, offlineAvailable: boolean, running: number): Fact[] {
  if (!c.found)
    return [
      { label: 'Installation', value: 'Not found on PATH', tone: 'warning' },
      { label: 'Runtime', value: 'Unavailable: Spectra cannot start it', tone: 'neutral' },
    ];
  return [
    { label: 'Installation', value: `Found at ${c.location ?? 'an unresolved path'}`, tone: 'ok' },
    {
      label: 'Version',
      value: c.version
        ? `${c.version} (from the ${c.versionSource ?? 'install layout'})`
        : 'Not determined: Spectra reads it only from the install layout and never runs the CLI to ask',
      tone: c.version ? 'ok' : 'neutral',
    },
    {
      label: 'Sign-in',
      value:
        'Not checked: Spectra does not read CLI credentials. A run that is not signed in fails with the CLI’s own message.',
      tone: 'neutral',
    },
    { label: 'Runtime', value: 'Available: runs start after your approval in Guardian’s window', tone: 'ok' },
    {
      label: 'Active runs',
      value: running ? `${running} running in this repository` : 'None in this repository',
      tone: running ? 'ok' : 'neutral',
    },
    {
      label: 'Execution profile',
      value: c.offlineReady
        ? 'Monitored or offline: both can start it'
        : 'Monitored only: unsandboxed under your account; launches are approved and recorded, not contained',
      tone: c.offlineReady ? 'ok' : 'warning',
    },
    {
      label: 'Isolation',
      value: c.offlineReason,
      tone: c.offlineReady ? 'ok' : offlineAvailable ? 'warning' : 'neutral',
    },
  ];
}

/** Steps for what is missing, for the person to carry out. Spectra installs and signs in nothing. */
export function connection_steps(c: AgentConnection, all: AgentConnections): string[] {
  const steps: string[] = [];
  const how = INSTALL[c.agent];
  if (!c.found) {
    steps.push(`Install it in a terminal: \`${how.install}\` (or the vendor's own installer).`);
    steps.push('Make sure the folder it installs to is on PATH for the account that starts Spectra, then Rescan.');
    steps.push(how.signIn);
    return steps;
  }
  steps.push(`If runs fail with a sign-in error: ${how.signIn}`);
  if (!c.offlineReady && all.offlineAvailable)
    steps.push(
      'To run it in the offline profile it must be a system binary under /usr/bin; otherwise use monitored mode.',
    );
  if (!all.offlineAvailable && all.os === 'linux')
    steps.push('For the offline profile, install bubblewrap from your distribution (it provides /usr/bin/bwrap).');
  return steps;
}
