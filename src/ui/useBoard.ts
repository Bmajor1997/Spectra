import { useCallback, useEffect, useState } from 'react';
import type { BoardView } from '../agents/assignments';

/** The repository's assignments, read from the native board and again whenever it changes (desktop only). */
export function useBoard(repo: string) {
  const [board, set_board] = useState<BoardView | null>(null);
  const [error, set_error] = useState('');
  const read = useCallback(
    () =>
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke<BoardView>('assignments_list', { repoId: repo }))
        .then((b) => (set_board(b), set_error('')))
        .catch((e) => set_error(e instanceof Error ? e.message : typeof e === 'string' ? e : 'Native request failed')),
    [repo],
  );
  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    void read();
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<string>('assignments-changed', (e) => e.payload === repo && void read()))
      .then((u) => (live ? (off = u) : u()))
      .catch(() => undefined);
    return () => {
      live = false;
      off?.();
    };
  }, [repo, read]);
  return { board, error, read };
}
