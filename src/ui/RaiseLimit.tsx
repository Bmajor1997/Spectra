import { useState } from 'react';
import { nextLimit, raiseLimit } from '../state/guardian';

/**
 * Beside a launch refused at the limit on agents running at once: the way
 * forward. Guardian's own window decides; the running agent is not touched.
 */
export function RaiseLimit({
  repo,
  message,
  then,
  onRaised,
  onError,
}: {
  repo: string;
  message: string;
  /** What happens after approval, completing the label ("and send"). */
  then?: string;
  onRaised: () => void;
  onError: (why: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const next = nextLimit(message);
  if (next === null) return null;
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        raiseLimit(repo, next)
          .then(onRaised)
          .catch((e) => onError(e instanceof Error ? e.message : String(e)))
          .finally(() => setBusy(false));
      }}
    >
      Raise limit to {next}
      {then ? ` ${then}` : ''}…
    </button>
  );
}
