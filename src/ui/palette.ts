import { create } from 'zustand';
import { fuzzy_score } from '../scene/search';

/** What the open palette searches: everything, or files and folders only. Null: closed. */
type Scope = 'all' | 'files';
export const usePalette = create<{ scope: Scope | null; show(scope: Scope | null): void }>((set) => ({
  scope: null,
  show: (scope) => set({ scope }),
}));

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
  | 'Security'
    | 'Repository'
    | 'File'
    | 'Folder'
    | 'Text'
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
export function rank_commands(commands: Command[], query: string, limit = 50): Ranked[] {
  const q = query.trim();
  if (!q) return commands.slice(0, limit).map((command) => ({ command, score: 0, matches: [] }));
  const out: Ranked[] = [];
  for (const command of commands) {
    const onTitle = fuzzy_score(q, command.title);
    const onAll = onTitle ?? fuzzy_score(q, `${command.group} ${command.title} ${command.terms ?? ''}`);
    if (!onAll) continue;
    // Titles beat incidental matches in the group or extra terms.
    out.push({ command, score: onAll.score + (onTitle ? 10 : 0), matches: onTitle?.matches ?? [] });
  }
  out.sort((a, b) => b.score - a.score || a.command.title.localeCompare(b.command.title));
  return out.slice(0, limit);
}

/**
 * Ctrl+K and Ctrl+Shift+P (Cmd on macOS) search everything; Ctrl+P, and "/" outside text fields,
 * search files and folders.
 */
export function palette_shortcut(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
  typing: boolean,
): Scope | null {
  if (e.altKey) return null;
  if (!(e.ctrlKey || e.metaKey)) return e.key === '/' && !typing ? 'files' : null;
  const k = e.key.toLowerCase();
  if (k === 'k' && !e.shiftKey) return 'all';
  return k === 'p' ? (e.shiftKey ? 'all' : 'files') : null;
}
