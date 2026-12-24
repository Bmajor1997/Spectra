import { useState } from 'react';
import { next_limit, raise_limit } from '../state/guardian';

/**
 * Beside a launch refused at the limit on agents running at once: the way
 * forward. Guardian's own window decides; the running agent is not touched.
 */
export function RaiseLimit({
  repo,
  message,
  then,
  on_raised,
  on_error,
}: {
  repo: string;
  message: string;
  /** What happens after approval, completing the label ("and send"). */
  then?: string;
  on_raised: () => void;
  on_error: (why: string) => void;
}) {
  const [busy, set_busy] = useState(false);
  const next = next_limit(message);
  if (next === null) return null;
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={() => {
        set_busy(true);
        raise_limit(repo, next)
          .then(on_raised)
          .catch((e) => on_error(e instanceof Error ? e.message : String(e)))
          .finally(() => set_busy(false));
      }}
    >
      Raise limit to {next}
      {then ? ` ${then}` : ''}…
    </button>
  );
}
