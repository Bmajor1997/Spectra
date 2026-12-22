import { useEffect, useState } from 'react';
import { bridge } from '../bridge';

import { useSpectra } from '../state/store';
import { hasDrafts, hasOtherDrafts } from '../state/drafts';
import { useAgents } from '../state/agents';

const writes = new Set([
  'create',
  'stage',
  'unstage',
  'hunk-stage',
  'hunk-unstage',
  'commit',
  'branch',
  'switch',
  'worktree',
  'worktree-remove',
  'fetch',
  'pull',
  'push',
  'create-pr',
  'reviewer',
  'code',
]);
/** One change block of a file, as listed by the desktop shell. */
interface Hunk {
  index: number;
  hash: string;
  text: string;
}
interface Parts {
  path: string;
  worktree: Hunk[];
  staged: Hunk[];
  error?: string;
}

export function SourceControl({ repoId, page = false }: { repoId: string; page?: boolean }) {
  const [shown, toggle] = useState(false);
  const open = page || shown;
  const [files, list] = useState<string[]>([]);
  const [value, edit] = useState('');
  const [message, compose] = useState('');
  const [review, reviewed] = useState('');
  const [remote, associate] = useState('');
  const [output, show] = useState('');
  const [busy, wait] = useState(false);
  const [confirmation, confirm] = useState<{ op: string; arg: string; proof: string; preview?: string } | null>(null);
  const [parts, setParts] = useState<Parts | null>(null);
  const repo = useSpectra((s) => s.model?.scene.repo);
  const source = useSpectra((s) => s.source?.path);
  const selected = useSpectra((s) => (s.selected === null ? null : s.model?.nodes[s.selected]?.path));
  const call = (op: string, arg = '', proof = '') =>
    import('@tauri-apps/api/core').then(({ invoke }) =>
      invoke<string>('interoperate', { repoId, op, value: arg, proof }),
    );
  // Parts belong to one repository and one listed file.
  useEffect(() => setParts(null), [repoId]);
  useEffect(() => {
    if (parts && !files.some((row) => row.slice(3) === parts.path)) setParts(null);
  }, [files, parts]);
  async function loadParts(path: string) {
    // Each side stands alone: one that cannot be split still shows the other.
    const [worktree, staged] = await Promise.allSettled(
      ['worktree', 'staged'].map((side) => call('hunks', path, side).then((json) => JSON.parse(json) as Hunk[])),
    );
    const errors = [
      worktree.status === 'rejected' && `Not staged: ${String(worktree.reason)}`,
      staged.status === 'rejected' && `Staged: ${String(staged.reason)}`,
    ].filter(Boolean);
    setParts({
      path,
      worktree: worktree.status === 'fulfilled' ? worktree.value : [],
      staged: staged.status === 'fulfilled' ? staged.value : [],
      ...(errors.length ? { error: errors.join(' · ') } : {}),
    });
  }
  async function act(op: string, arg = '', authorized = false, proof = '') {
    if (busy) return;
    wait(true);
    try {
      if ((op === 'hunk-stage' || op === 'hunk-unstage') && !authorized) {
        const side = op === 'hunk-stage' ? parts?.worktree : parts?.staged;
        const hunk = side?.find((h) => `${h.index}:${h.hash}` === proof);
        confirm({ op, arg, proof, preview: hunk?.text });
        return;
      }
      if (writes.has(op) && !authorized) {
        const token = ['push', 'pull', 'fetch'].includes(op)
          ? await call(`${op}-target`)
          : op === 'commit'
            ? review
            : ['reviewer', 'create-pr'].includes(op)
              ? remote
              : '';
        confirm({ op, arg, proof: token });
        return;
      }
      confirm(null);
      if (op === 'worktree-remove' && [...useAgents.getState().conversations].some(([, c]) => c.running().length))
        throw Error('Finish running agents before removing a worktree.');
      // Edits kept for another worktree may belong to the one being removed.
      if (op === 'worktree-remove' && hasOtherDrafts(repoId))
        throw Error('Save or discard unsaved edits in other worktrees or repositories before removing a worktree.');
      if (
        ['pull', 'switch'].includes(op) &&
        (hasDrafts(repoId) ||
          [...useAgents.getState().conversations].some(([k, c]) => k.startsWith(repoId + '/') && c.running().length))
      )
        throw Error('Save drafts and finish running agents before changing the worktree.');
      const result = await call(op, arg, proof);
      if (op === 'review') reviewed(result);
      if (op === 'commit') compose('');
      if (op === 'prs') associate(result.split('\n')[0]);
      if (writes.has(op)) reviewed('');
      // Rebuild branch, worktree and scene data through the same request
      // ordering as the picker. Never reopen a repo the user has left.
      const state = useSpectra.getState();
      if (
        state.repoId === repoId &&
        !state.loading &&
        [
          'status',
          'switch',
          'worktree',
          'worktree-remove',
          'branch',
          'pull',
          'commit',
          'create',
          'stage',
          'unstage',
          'hunk-stage',
          'hunk-unstage',
        ].includes(op)
      ) {
        await state.openRepository(
          bridge.rescan(repoId).then((scene) => ({ repoId, scene })),
          true,
        );
      }
      // Index changes, and Refresh changes (the files may have changed on disk), reload open parts
      // so the shown blocks and their staging proofs match the current diff.
      if (
        parts &&
        ['status', 'stage', 'unstage', 'hunk-stage', 'hunk-unstage', 'commit', 'switch', 'pull'].includes(op)
      )
        await loadParts(parts.path);
      if (op === 'status' || writes.has(op)) {
        list((await call('status')).split('\0').filter(Boolean));
      }
      show(op === 'status' ? await call('summary') : result || 'Command completed without output.');
    } catch (e) {
      show(String(e));
    } finally {
      wait(false);
    }
  }
  const button = (op: string, arg = '', label = op) => (
    <button key={op} className="btn" disabled={busy || !!confirmation} onClick={() => void act(op, arg)}>
      {label}
    </button>
  );
  return (
    <>
      {!page && (
        <button
          className="btn btn--ghost"
          aria-expanded={open}
          onClick={() => {
            toggle(!open);
            confirm(null);
          }}
        >
          Git
        </button>
      )}
      {open && (
        <section className={`git-panel${page ? ' git-panel--page' : ''}`} aria-label="Source control">
          <header>
            <strong>Source control · {repo?.name}</strong>
            {!page && (
              <button
                className="btn"
                onClick={() => {
                  toggle(false);
                  confirm(null);
                }}
              >
                Close
              </button>
            )}
          </header>
          <small>
            {repo?.root} · Only run Git in trusted repositories. Local hooks and configuration apply. Refresh after
            external edits.
          </small>
          {confirmation && (
            <div className="git-confirm">
              <strong>
                Confirm {confirmation.op} {confirmation.arg}
              </strong>
              <pre>{confirmation.preview ?? confirmation.proof}</pre>
              <button
                className="btn"
                disabled={busy}
                onClick={() => void act(confirmation.op, confirmation.arg, true, confirmation.proof)}
              >
                Confirm {confirmation.op}
              </button>
              <button className="btn" onClick={() => confirm(null)}>
                Cancel
              </button>
            </div>
          )}
          <div>
            {button('status', '', 'Refresh changes')}
            {button('history')}
            {button('branches')}
            {button('trees')}
          </div>
          {(source || selected) && (
            <div>
              {source || selected} {['code', 'diff', 'stage'].map((op) => button(op, source || selected || ''))}
            </div>
          )}
          {files.map((row) => {
            const path = row.slice(3);
            const conflict = /^(DD|AU|UD|UA|DU|AA|UU)$/.test(row.slice(0, 2));
            return (
              <div key={path}>
                <code>{row}</code>
                {conflict && <strong> Git conflict · resolve in editor before staging</strong>}
                {['diff', 'cached', 'stage', 'unstage'].map((op) => button(op, path))}
                <button
                  className="btn"
                  disabled={busy || !!confirmation}
                  aria-expanded={parts?.path === path}
                  onClick={() => (parts?.path === path ? setParts(null) : void loadParts(path))}
                >
                  parts
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    const s = useSpectra.getState();
                    const index = s.model?.byPath.get(path);
                    if (index !== undefined) {
                      s.select(index);
                      s.focusNode(index);
                    } else show('Path unavailable in this scene. Refresh the repository.');
                  }}
                >
                  Locate
                </button>
                {parts?.path === path && (
                  <div className="git-parts">
                    {parts.error && <p role="alert">{parts.error}</p>}
                    {!parts.error && !parts.worktree.length && !parts.staged.length && <p>No text changes to split.</p>}
                    {(
                      [
                        ['Not staged', parts.worktree, 'hunk-stage', 'Stage change'],
                        ['Staged', parts.staged, 'hunk-unstage', 'Unstage change'],
                      ] as const
                    ).map(
                      ([title, hunks, op, label]) =>
                        hunks.length > 0 && (
                          <div key={op}>
                            <strong>
                              {title} · {hunks.length}
                            </strong>
                            {hunks.map((h) => (
                              <div key={`${op}${h.index}${h.hash}`} className="git-hunk">
                                <pre>{h.text}</pre>
                                <button
                                  className="btn"
                                  disabled={busy || !!confirmation}
                                  onClick={() => void act(op, path, false, `${h.index}:${h.hash}`)}
                                >
                                  {label}
                                </button>
                              </div>
                            ))}
                          </div>
                        ),
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <textarea
            aria-label="Commit message"
            placeholder="Commit message"
            value={message}
            onChange={(e) => compose(e.target.value)}
          />
          {button('review', '', 'Review staged')}
          {review && message.trim() && button('commit', message)}
          <details>
            <summary>Branches, worktrees &amp; GitHub</summary>
            <input
              aria-label="Operation argument"
              value={value}
              onChange={(e) => edit(e.target.value)}
              placeholder="Root filename, branch, PR number, PR title or reviewer"
            />
            <p>
              New worktrees use a new branch and sibling directory spectra-<em>branch</em>. Remove worktree deletes that
              sibling directory only when it has no uncommitted or untracked files; the branch is kept.
            </p>
            {['create', 'branch', 'switch', 'worktree'].map((op) => button(op, value))}
            {button('worktree-remove', value, 'remove worktree')}
            <p>Origin · pull fast-forward only · push current feature branch</p>
            {['fetch', 'pull', 'push'].map((op) => button(op))}
            <p>
              GitHub CLI · authenticate with gh auth login outside Spectra. List PRs to verify association before
              writes. PRs target the repository&apos;s default branch; push first. Each remote write is checked with the
              remote or GitHub afterwards.
            </p>
            {['prs', 'runs', 'rules', 'protection'].map((op) => button(op))}
            {['pr', 'patch', 'comments', 'checks', 'create-pr', 'reviewer'].map((op) => button(op, value))}
          </details>
          <pre role="status">{busy ? 'Working…' : output}</pre>
        </section>
      )}
    </>
  );
}
