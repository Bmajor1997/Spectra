/** One side of a file's git status: what would be committed, or what would not. */
export interface Change {
  path: string;
  /** In words: "modified", "new file", … */
  what: string;
}
export interface GitStatus {
  conflicts: Change[];
  staged: Change[];
  unstaged: Change[];
}

const WHAT: Record<string, string> = { M: 'modified', A: 'new file', D: 'deleted', T: 'type changed', '?': 'new file, untracked' };

/**
 * Split `git status --porcelain=v1 -z --no-renames` into its two sides. A file
 * with staged and later edits is in both lists, because a commit would take
 * only the staged part.
 */
export function parse_status(raw: string): GitStatus {
  const out: GitStatus = { conflicts: [], staged: [], unstaged: [] };
  for (const row of raw.split('\0')) {
    if (row.length < 4) continue;
    const [index, tree] = row;
    const path = row.slice(3);
    if (/^(DD|AU|UD|UA|DU|AA|UU)$/.test(index + tree)) {
      out.conflicts.push({ path, what: 'conflict' });
      continue;
    }
    const say = (c: string) => WHAT[c] ?? 'changed';
    if (index !== ' ' && index !== '?') out.staged.push({ path, what: say(index) });
    if (tree !== ' ') out.unstaged.push({ path, what: say(tree) });
  }
  return out;
}
