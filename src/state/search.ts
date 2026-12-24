import { create } from 'zustand';
import type { SourceFile } from '../bridge';

/**
 * Search the text of the open repository's indexed files. Files are read
 * through the same read-only path the source panel uses, so the same limits
 * apply (no `.git`, no files outside the repository, 2 MB per file). Binary
 * and truncated files are skipped. In-memory only.
 */
export interface Match {
  line: number;
  column: number;
  /** The matching line, trimmed for display. */
  preview: string;
}
interface FileMatches {
  path: string;
  matches: Match[];
}

const MAX_FILES = 5000;
const MAX_MATCHES = 500;
const PREVIEW = 160;

/**
 * Lowercased one character at a time, with where each lowercased unit came from in `text`:
 * some characters lowercase to more than one (`İ` to `i̇`), which would otherwise shift columns.
 */
function fold_case(text: string): { text: string; from: number[] } {
  let out = '';
  const from: number[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    const low = ch.toLowerCase();
    for (let k = 0; k < low.length; k++) from.push(i);
    out += low;
    i += ch.length;
  }
  return { text: out, from };
}

/** Literal matches of `query` in `text`, at most `limit`. Lines and columns are 1-based. */
export function find_in_text(text: string, query: string, caseSensitive: boolean, limit = MAX_MATCHES): Match[] {
  if (!query) return [];
  // Folded the same way as each line, so both sides lowercase alike.
  const needle = caseSensitive ? query : fold_case(query).text;
  const out: Match[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    const raw = lines[i].replace(/\r$/, '');
    const hay = caseSensitive ? { text: raw, from: null } : fold_case(raw);
    let at = hay.text.indexOf(needle);
    while (at !== -1 && out.length < limit) {
      const column = hay.from ? hay.from[at] : at;
      const start = Math.max(0, column - 40);
      out.push({ line: i + 1, column: column + 1, preview: (start ? '…' : '') + raw.slice(start, start + PREVIEW).trim() });
      at = hay.text.indexOf(needle, at + Math.max(1, needle.length));
    }
  }
  return out;
}

export interface SearchSummary {
  results: FileMatches[];
  searched: number;
  skipped: number;
  /** Stopped early: too many files or matches. */
  limited: boolean;
}

/** Search `paths` with a few reads at a time. Stops when `cancelled()` turns true. */
export async function search_files(
  paths: readonly string[],
  read: (path: string) => Promise<SourceFile>,
  query: string,
  caseSensitive: boolean,
  cancelled: () => boolean,
  on_progress?: (summary: SearchSummary) => void,
  concurrency = 8,
): Promise<SearchSummary> {
  const summary: SearchSummary = { results: [], searched: 0, skipped: 0, limited: paths.length > MAX_FILES };
  const queue = paths.slice(0, MAX_FILES);
  let total = 0;
  let next = 0;
  const worker = async () => {
    while (next < queue.length && !cancelled() && total < MAX_MATCHES) {
      const path = queue[next++];
      try {
        const file = await read(path);
        if (file.binary || file.truncated) {
          summary.skipped++;
          continue;
        }
        summary.searched++;
        const matches = find_in_text(file.text, query, caseSensitive, MAX_MATCHES - total);
        if (matches.length) {
          total += matches.length;
          summary.results.push({ path, matches });
          on_progress?.(summary);
        }
      } catch {
        summary.skipped++;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (total >= MAX_MATCHES) summary.limited = true;
  summary.results.sort((a, b) => a.path.localeCompare(b.path));
  return summary;
}

interface FindState {
  open: boolean;
  set_open(open: boolean): void;
  /** Text to look for at once, from the search box. */
  asked: { text: string } | null;
  find(text: string): void;
}
export const useFind = create<FindState>((set) => ({
  open: false,
  set_open: (open) => set({ open }),
  asked: null,
  find: (text) => set({ open: true, asked: { text } }),
}));
