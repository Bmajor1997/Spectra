import { useEffect, useState } from 'react';
import { bridge, type GenesisRecord } from '../bridge';

export const VERB: Record<GenesisRecord['kind'], string> = {
  created: 'Created',
  modified: 'Changed',
  renamed: 'Renamed',
  deleted: 'Deleted',
};

const format_time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The time, with the date when it was not today (history from earlier launches). */
export const format_when = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString()
    ? format_time(ms)
    : `${new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' })} ${format_time(ms)}`;

export const NO_EARLIER =
  'No earlier text to compare: Spectra keeps a file’s text only from changes it sees while running, never for binary files or files over 512 KiB, and this file is not in the last commit as text.';

/** Why a version's text is gone, when no note says otherwise. */
export const DROPPED =
  'dropped to stay within the size limit, or not saved from an earlier launch because it looked like it held a credential';

/** What a screen reader calls the two sides of a comparison. */
export const DIFF_NAMES = { originalAriaLabel: 'Before', modifiedAriaLabel: 'After' };

type Text = { text: string | null; label: string };

/** The text before and after a change, from kept versions or the last commit. */
export function useTexts(repoId: string, r: GenesisRecord | undefined): { before: Text; after: Text } | null {
  const [texts, set_texts] = useState<{ seq: number; before: Text; after: Text } | null>(null);
  useEffect(() => {
    if (!r || r.dir) return;
    let live = true;
    const version = (id: number | null) => (id === null ? Promise.resolve(null) : bridge.genesis_version(repoId, id));
    // A version can be dropped to stay within the memory budget: say so.
    const kept = async (id: number | null, none: string, label: string): Promise<Text> => {
      if (id === null) return { text: null, label: none };
      const text = await version(id);
      return text === null ? { text: null, label: 'No longer kept' } : { text, label };
    };
    void (async () => {
      const after: Text =
        r.kind === 'deleted' ? { text: '', label: 'Deleted' } : await kept(r.version, r.note ?? 'Not kept', 'After');
      let before: Text;
      if (r.kind === 'created') before = { text: '', label: 'New file' };
      else if (r.previous !== null) before = await kept(r.previous, 'Not kept', 'Before (seen earlier)');
      else {
        const committed = await bridge.genesis_committed(repoId, r.from ?? r.path);
        before =
          committed === null ? { text: null, label: 'Not seen before' } : { text: committed, label: 'Last commit' };
      }
      if (live) set_texts({ seq: r.seq, before, after });
    })();
    return () => {
      live = false;
    };
  }, [repoId, r]);
  return r && texts?.seq === r.seq ? texts : null;
}
