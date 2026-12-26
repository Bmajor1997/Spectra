import type { AgentKind } from '../bridge';

/**
 * Scoped agent conversations (Guardian §6–§7): pairs started from a reply in
 * Relay, and groups started from the developer's own message. The native side
 * carries every turn; this module only shows them. See src-tauri/src/talks.rs.
 */
export const BUDGETS = [2, 4, 6, 8] as const;
/** Turns each group agent can be given per developer message (spectra-core `talk::ROUNDS`). */
export const ROUNDS = [1, 2, 3] as const;
/** The line a group agent ends its reply with to choose the next speaker (spectra-core `talk::NEXT`). */
export const NEXT = 'Next:';
/** Agents in a group, besides the developer (spectra-core `talk::GROUP_SIZES`). */
export const GROUP_SIZE = { min: 2, max: 4 } as const;
/** Longest developer message in a group (spectra-core `talk::GROUP_MESSAGE`). */
export const GROUP_MESSAGE = 6000;
/** Who the developer is in a group's turns (spectra-core `talk::DEVELOPER`). */
export const DEVELOPER = 'You (the developer)';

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
  /** The previous speaker chose this agent with a `Next:` line, rather than the order. */
  chosen: boolean;
}
export interface TalkInfo {
  id: number;
  /** Agent labels in turn order (CL-01, CX-01, …). */
  members: string[];
  /** Started from the developer's message, who takes part. */
  group: boolean;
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
  /** The developer's messages, each with the number of turns before it. */
  notes: [number, string][];
  /** Groups: turns each agent has left, in member order. */
  left: number[];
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
export function talk_summary(t: TalkInfo): [string, string][] {
  const flagged = [...t.log.flatMap((l) => l.findings), ...t.held].length;
  const carried = t.state === 'held' ? 'Spectra carried each reply until this one' : 'Spectra carried each reply';
  const next =
    t.state === 'active'
      ? t.current !== null
        ? `Waiting for run #${t.current}; ${t.turns - t.used} turn${t.turns - t.used === 1 ? '' : 's'} left after it`
        : 'Starting the next turn'
      : t.state === 'held'
        ? 'Review the held message; nothing more is carried'
        : `Ended: ${t.reason ?? 'no reason recorded'}`;
  return [
    ['Who', t.group ? `You, ${t.members.join(', ')}` : t.members.join(' and ')],
    ['What', `${t.purpose}, ${t.used} of ${t.turns} turns`],
    ['Why', t.objective],
    ['Where', `This worktree, ${t.isolated ? 'isolated offline runs' : 'unsandboxed runs'}`],
    [
      'How',
      flagged
        ? `${carried}; Guardian recorded ${flagged} finding${flagged === 1 ? '' : 's'}`
        : `${carried}; Guardian found nothing to flag`,
    ],
    ["What's next", next],
  ];
}

/** "CL-01" → Claude Code slot 1. */
export function parse_label(label: string): { agent: AgentKind; slot: number } | null {
  const m = /^(CL|CX)-(\d{2,3})$/.exec(label);
  if (!m) return null;
  return { agent: m[1] === 'CX' ? 'codex' : 'claude-code', slot: Number(m[2]) };
}

export type ThreadItem =
  | { kind: 'developer'; text: string }
  | {
      kind: 'turn';
      run: number;
      /** The agent that answered in this turn. */
      by: string;
      /** The agent whose reply chose `by` to speak next, if one did. */
      chosenBy: string | null;
      findings: Finding[];
      replies: string[];
      state: 'working' | 'answered' | 'silent';
    };

/**
 * A group's thread in order: the developer's messages where they were sent,
 * then each agent's turn with what it replied. Replies come from that agent's
 * own transcript (`reply(label, run)`); nothing is invented.
 */
export function group_thread(
  t: TalkInfo,
  reply: (label: string, run: number) => { texts: string[]; running: boolean },
): ThreadItem[] {
  const out: ThreadItem[] = [];
  const notes_at = (i: number) =>
    t.notes.filter(([at]) => at === i).forEach(([, text]) => out.push({ kind: 'developer', text }));
  t.log.forEach((turn, i) => {
    notes_at(i);
    const r = reply(turn.to, turn.run);
    out.push({
      kind: 'turn',
      run: turn.run,
      by: turn.to,
      chosenBy: turn.chosen ? turn.from : null,
      findings: turn.findings,
      replies: r.texts,
      state: r.running ? 'working' : r.texts.length ? 'answered' : 'silent',
    });
  });
  notes_at(t.log.length);
  return out;
}

/** The next free slot numbers for a new group's members, avoiding `taken` labels. */
export function free_slots(agents: AgentKind[], taken: Set<string>): { agent: AgentKind; slot: number }[] {
  const used = new Set(taken);
  return agents.map((agent) => {
    let slot = 1;
    const label = () => `${agent === 'codex' ? 'CX' : 'CL'}-${String(slot).padStart(2, '0')}`;
    while (used.has(label()) && slot < 999) slot++;
    used.add(label());
    return { agent, slot };
  });
}
