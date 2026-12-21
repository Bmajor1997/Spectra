/**
 * Scoped agent conversations (Guardian §6–§7). The native side carries every
 * turn; this module only shows them. See src-tauri/src/talks.rs.
 */
export const BUDGETS = [2, 4, 6, 8] as const;

interface Finding {
  rule: string;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  evidence: string;
}
interface Turn {
  run: number;
  from: string;
  to: string;
  findings: Finding[];
}
export interface TalkInfo {
  id: number;
  first: string;
  second: string;
  purpose: string;
  objective: string;
  turns: number;
  used: number;
  isolated: boolean;
  openedAtMs: number;
  state: 'active' | 'held' | 'ended';
  reason: string | null;
  log: Turn[];
  held: Finding[];
  current: number | null;
}
export interface TurnStarted {
  repoId: string;
  agent: 'claude-code' | 'codex';
  slot: number;
  runId: number;
  prompt: string;
  talk: number;
}

/** Who, what, why, where, how and what's next, from the native record only. */
export function talkSummary(t: TalkInfo): [string, string][] {
  const flagged = t.log.flatMap((l) => l.findings);
  const next =
    t.state === 'active'
      ? t.current !== null
        ? `Waiting for run #${t.current}; ${t.turns - t.used} turn${t.turns - t.used === 1 ? '' : 's'} left after it`
        : 'Starting the next turn'
      : t.state === 'held'
        ? 'Review the held message; nothing more is carried'
        : `Ended: ${t.reason ?? 'no reason recorded'}`;
  return [
    ['Who', `${t.first} and ${t.second}`],
    ['What', `${t.purpose}, ${t.used} of ${t.turns} turns`],
    ['Why', t.objective],
    ['Where', `This worktree, ${t.isolated ? 'isolated offline runs' : 'unsandboxed runs'}`],
    [
      'How',
      flagged.length
        ? `Spectra carried each reply; Guardian recorded ${flagged.length} finding${flagged.length === 1 ? '' : 's'}`
        : 'Spectra carried each reply; Guardian found nothing to flag',
    ],
    ["What's next", next],
  ];
}
