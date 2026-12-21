import { fuzzyScore } from '../scene/search';

/**
 * Command palette model. Commands are plain data built from the current
 * state; the palette only lists what can run right now and never runs
 * anything consequential (no Git writes, no agent sends, no emergency stop):
 * those keep their own confirmations in their own panels.
 */
export interface Command {
  id: string;
  group:
    | 'Navigate'
    | 'Workspace'
    | 'View'
    | 'Layout'
    | 'Agents'
    | 'Diagnostics'
    | 'Repository'
    | 'File'
    | 'Folder'
    | 'Agent'
    | 'Conversation'
    | 'Assignment'
    | 'Incident';
  title: string;
  /** A second line (global search hits: where the match is). */
  detail?: string;
  /** Keyboard shortcut shown beside the title. */
  keys?: string;
  /** Extra words that should match (for example the shortcut's name). */
  terms?: string;
  run(): void;
}

export interface Ranked {
  command: Command;
  score: number;
  /** Matched character positions in `title`. */
  matches: number[];
}

/** Rank commands by fuzzy match on group + title + terms; an empty query keeps the given order. */
export function rank(commands: Command[], query: string, limit = 50): Ranked[] {
  const q = query.trim();
  if (!q) return commands.slice(0, limit).map((command) => ({ command, score: 0, matches: [] }));
  const out: Ranked[] = [];
  for (const command of commands) {
    const onTitle = fuzzyScore(q, command.title);
    const onAll = onTitle ?? fuzzyScore(q, `${command.group} ${command.title} ${command.terms ?? ''}`);
    if (!onAll) continue;
    // Titles beat incidental matches in the group or extra terms.
    out.push({ command, score: onAll.score + (onTitle ? 10 : 0), matches: onTitle?.matches ?? [] });
  }
  out.sort((a, b) => b.score - a.score || a.command.title.localeCompare(b.command.title));
  return out.slice(0, limit);
}

/** Ctrl+K, Ctrl+Shift+P (Cmd on macOS) open the palette. */
export function isPaletteShortcut(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
): boolean {
  if (e.altKey || !(e.ctrlKey || e.metaKey)) return false;
  const k = e.key.toLowerCase();
  return (k === 'k' && !e.shiftKey) || (k === 'p' && e.shiftKey);
}
