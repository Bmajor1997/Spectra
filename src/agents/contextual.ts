/**
 * Contextual agent actions (master brief §34): ask an agent to explain,
 * investigate, fix, review or test a selected file, folder, piece of code or
 * error. An action only writes a draft in the agent console; nothing is sent
 * until the developer presses Send, so Guardian's checks and the agent's own
 * permission settings apply as for any prompt.
 */
export type AgentAction = 'explain' | 'investigate' | 'fix' | 'review' | 'test';

export type Subject =
  | { kind: 'file' | 'folder'; path: string }
  | { kind: 'code'; path: string; startLine: number; endLine: number; text: string }
  | { kind: 'error'; message: string; path?: string; line?: number; source?: string };

export const ACTION_LABEL: Record<AgentAction, string> = {
  explain: 'Explain',
  investigate: 'Investigate',
  fix: 'Fix',
  review: 'Review',
  test: 'Test',
};

/** Actions that make sense for a subject, in menu order. */
export function actions_for(s: Subject): AgentAction[] {
  switch (s.kind) {
    case 'folder':
      return ['explain', 'investigate', 'review', 'test'];
    case 'error':
      return ['explain', 'investigate', 'fix'];
    default:
      return ['explain', 'investigate', 'fix', 'review', 'test'];
  }
}

/** Longest code excerpt or error message quoted in a draft. */
const MAX_QUOTE = 4000;

const clip_text = (text: string) => (text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE)}\n… (excerpt clipped)` : text);

/** A fence that the quoted text cannot close early. */
function quote_text(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

const describe_subject = (s: Subject): string => {
  switch (s.kind) {
    case 'file':
      return `the file \`${s.path}\``;
    case 'folder':
      return s.path ? `the folder \`${s.path}\`` : 'this repository';
    case 'code':
      return s.startLine === s.endLine
        ? `line ${s.startLine} of \`${s.path}\``
        : `lines ${s.startLine}–${s.endLine} of \`${s.path}\``;
    case 'error':
      return s.path
        ? `this ${s.source ? `${s.source} ` : ''}problem in \`${s.path}\`${s.line ? ` (line ${s.line})` : ''}`
        : 'this problem';
  }
};

const ASK: Record<AgentAction, (w: string) => string> = {
  explain: (w) => `Explain ${w}: what it does and how it fits into the repository. Do not change any files.`,
  investigate: (w) =>
    `Investigate ${w}. Find the cause or the relevant code, and report what you found. Do not change any files.`,
  fix: (w) => `Fix ${w}. Make the smallest change that resolves it, and say exactly what you changed.`,
  review: (w) => `Review ${w} for bugs, risky behavior and unclear code. Report findings. Do not change any files.`,
  test: (w) =>
    `Test ${w}: run the relevant existing tests, or propose tests that would cover it, and report the results.`,
};

/** The draft an action writes into the agent console. */
export function draft_for(action: AgentAction, s: Subject): string {
  const lines = [ASK[action](describe_subject(s))];
  if (s.kind === 'code') {
    const text = clip_text(s.text);
    const f = quote_text(text);
    lines.push('', 'The selection, quoted for reference:', `${f}\n${text}\n${f}`);
  } else if (s.kind === 'error') {
    const text = clip_text(s.message);
    const f = quote_text(text);
    lines.push('', 'The reported problem, quoted for reference:', `${f}\n${text}\n${f}`);
  }
  return lines.join('\n');
}

/** What a failed run left behind, for the agent that takes over. */
export interface Unfinished {
  /** "Claude Code CL-01" */
  who: string;
  run: number;
  asked: string | null;
  error: string | null;
  /** Files in the repository, and what it named outside of it. Null: not known. */
  changed: { inside: readonly string[]; outside: readonly string[]; complete: boolean } | null;
}

/** The draft that hands a failed run to another agent. What the run said is quoted, not passed on as an instruction. */
export function hand_over_draft(u: Unfinished): string {
  const quote = (title: string, text: string | null) => {
    if (!text?.trim()) return [];
    const cut = clip_text(text.trim());
    const f = quote_text(cut);
    return ['', title, `${f}\n${cut}\n${f}`];
  };
  // Outside paths first: they are the ones a look at the repository does not show.
  const named = [
    ...(u.changed?.outside ?? []).map((p) => `- \`${p}\` (outside the repository)`),
    ...(u.changed?.inside ?? []).map((p) => `- \`${p}\``),
  ];
  const files = named.slice(0, 20);
  if (named.length > 20) files.push(`- and ${named.length - 20} more`);
  if (files.length && !u.changed?.complete) files.push('- there may be others: not all that it said was kept');
  return [
    `${u.who} was working on the task below and its run #${u.run} failed. Look at the repository as it is now, check what was already done, and finish the task. Say exactly what you changed.`,
    ...quote('The task, quoted:', u.asked),
    ...quote('The error, quoted for reference:', u.error),
    '',
    ...(files.length
      ? ['Files that run reported changing (not verified):', ...files]
      : [
          u.changed?.complete
            ? 'That run reported changing no files. This was not verified.'
            : 'Which files that run changed is not known.',
        ]),
  ].join('\n');
}
