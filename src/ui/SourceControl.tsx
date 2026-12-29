import { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';

import { useSpectra } from '../state/store';
import { has_drafts, has_other_drafts } from '../state/drafts';
import { useAgents } from '../state/agents';
import { useShell } from '../state/shell';
import { map_beside, type ReviewStep } from '../state/views';
import { open_from_event, type MenuItem } from './ContextMenu';
import { file_change_menu } from './menus';
import { ReviewChecks, open_checks } from './Checks';
import { ReadyToMerge } from './ReviewParts';
import { parse_status, type Change, type GitStatus } from './gitStatus';
import { shown_path } from './shownPath';

/** Operations that act on the typed value: nothing to ask Guardian about without one. */
const NEEDS_VALUE = new Set(['create', 'branch', 'switch', 'worktree', 'worktree-remove', 'pr', 'patch', 'comments', 'checks', 'create-pr', 'reviewer']);
const CLEAN: GitStatus = { conflicts: [], staged: [], unstaged: [] };

const writes = new Set([
  'create',
  'stage',
  'stage-all',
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

/** What each command's button says. */
const LABEL: Record<string, string> = {
  history: 'History',
  branches: 'Branches',
  trees: 'Worktrees',
  code: 'Open in your editor',
  diff: 'View changes',
  stage: 'Stage',
  create: 'Create file',
  branch: 'New branch',
  switch: 'Switch branch',
  worktree: 'New worktree',
  fetch: 'Fetch',
  pull: 'Pull',
  push: 'Push',
  prs: 'List pull requests',
  runs: 'Workflow runs',
  rules: 'Repository rules',
  protection: 'Branch protection',
  pr: 'Pull request',
  patch: 'Pull request changes',
  comments: 'Comments',
  checks: 'Pull request checks',
  'create-pr': 'Create pull request',
  reviewer: 'Request reviewer',
  commit: 'Commit',
};

/**
 * Source control for one repository. With `step` (the new layout's Review) it shows one step of
 * the path to a merge at a time; the draft message, review and results are the same throughout.
 */
export function SourceControl({ repoId, page = false, step }: { repoId: string; page?: boolean; step?: ReviewStep }) {
  const [shown, toggle] = useState(false);
  const open = page || shown;
  const [files, list] = useState<GitStatus | null>(null);
  const [value, edit] = useState('');
  const [message, compose] = useState('');
  const [review, reviewed] = useState('');
  const [remote, associate] = useState('');
  const [output, show] = useState('');
  const [busy, wait] = useState(false);
  const [parts, set_parts] = useState<Parts | null>(null);
  const repo = useSpectra((s) => s.model?.scene.repo);
  const source = useSpectra((s) => s.source?.path);
  const selected = useSpectra((s) => (s.selected === null ? null : s.model?.nodes[s.selected]?.path));
  const call = (op: string, arg = '', proof = '') =>
    import('@tauri-apps/api/core').then(({ invoke }) =>
      invoke<string>('interoperate', { repoId, op, value: arg, proof }),
    );
  // Parts belong to one repository and one listed file.
  useEffect(() => set_parts(null), [repoId]);
  // A review shows what changed without a press of Refresh: read again whenever the repository
  // was rescanned and the page is on screen (this only reads).
  const reading = useShell((s) => s.workspace === 'source-control') && step !== undefined;
  const scan = useSpectra((s) => s.model);
  const [unread, set_unread] = useState<string | null>(null);
  /** Counts requests, so an answer from before a write never replaces the one after it. */
  const asked = useRef(0);
  useEffect(() => {
    if (!reading) return;
    const id = ++asked.current;
    call('status').then(
      (s) => {
        if (id !== asked.current) return;
        list(parse_status(s));
        set_unread(null);
      },
      (e) => id === asked.current && set_unread(String(e)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, repoId, scan]);
  const { conflicts, staged, unstaged } = files ?? CLEAN;
  useEffect(() => {
    if (parts && files && ![...files.staged, ...files.unstaged, ...files.conflicts].some((f) => f.path === parts.path))
      set_parts(null);
  }, [files, parts]);
  async function load_parts(path: string) {
    // Each side stands alone: one that cannot be split still shows the other.
    const [worktree, staged] = await Promise.allSettled(
      ['worktree', 'staged'].map((side) => call('hunks', path, side).then((json) => JSON.parse(json) as Hunk[])),
    );
    const errors = [
      worktree.status === 'rejected' && `Not staged: ${String(worktree.reason)}`,
      staged.status === 'rejected' && `Staged: ${String(staged.reason)}`,
    ].filter(Boolean);
    set_parts({
      path,
      worktree: worktree.status === 'fulfilled' ? worktree.value : [],
      staged: staged.status === 'fulfilled' ? staged.value : [],
      ...(errors.length ? { error: errors.join(' · ') } : {}),
    });
  }
  // Guardian's own window asks before every write and names what it changes, so nothing is
  // confirmed twice here. `proof` ties the request to what was listed: the native side
  // compares it with the repository again after the approval.
  async function act(op: string, arg = '', given = '') {
    if (busy) return;
    wait(true);
    try {
      let proof = given;
      if (['push', 'pull', 'fetch'].includes(op)) proof = await call(`${op}-target`);
      else if (op === 'commit') proof = review;
      else if (['reviewer', 'create-pr'].includes(op)) proof = remote;
      if (op === 'worktree-remove' && [...useAgents.getState().conversations].some(([, c]) => c.running().length))
        throw Error('Finish running agents before removing a worktree.');
      // Edits kept for another worktree may belong to the one being removed.
      if (op === 'worktree-remove' && has_other_drafts(repoId))
        throw Error('Save or discard unsaved edits in other worktrees or repositories before removing a worktree.');
      if (
        ['pull', 'switch'].includes(op) &&
        (has_drafts(repoId) ||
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
          'stage-all',
          'unstage',
          'hunk-stage',
          'hunk-unstage',
        ].includes(op)
      ) {
        await state.open_repository(
          bridge.rescan(repoId).then((scene) => ({ repoId, scene })),
          true,
        );
      }
      // Index changes, and Refresh changes (the files may have changed on disk), reload open parts
      // so the shown blocks and their staging proofs match the current diff.
      if (
        parts &&
        ['status', 'stage', 'stage-all', 'unstage', 'hunk-stage', 'hunk-unstage', 'commit', 'switch', 'pull'].includes(op)
      )
        await load_parts(parts.path);
      if (op === 'status' || writes.has(op)) {
        const id = ++asked.current;
        const now = parse_status(await call('status'));
        if (id === asked.current) {
          list(now);
          set_unread(null);
        }
      }
      show(op === 'status' ? await call('summary') : result || 'Command completed without output.');
    } catch (e) {
      show(String(e));
    } finally {
      wait(false);
    }
  }
  const button = (op: string, arg = '', label = LABEL[op] ?? op) => (
    <button
      key={op}
      className="btn"
      disabled={busy || (op === 'checks' && !/^[1-9]\d{0,9}$/.test(arg.trim())) || (NEEDS_VALUE.has(op) && !arg.trim())}
      onClick={() => {
        if (op === 'runs') open_checks(repoId);
        else if (op === 'checks') open_checks(repoId, Number(arg));
        else void act(op, arg);
      }}
    >
      {label}
    </button>
  );
  const parts_of = (path: string) =>
    parts?.path === path && (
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
                        disabled={busy}
                        onClick={() => void act(op, path, `${h.index}:${h.hash}`)}
                      >
                        {label}
                      </button>
                    </div>
                  ))}
                </div>
              ),
          )}
        </div>
    );
  const locate = (path: string) => {
    const s = useSpectra.getState();
    const index = s.model?.byPath.get(path);
    if (index !== undefined) {
      s.select(index);
      // The new layout shows the map beside this panel: move it there and stay here.
      s.focus_node(index, { quiet: map_beside() });
    } else show('Path unavailable in this scene. Refresh the repository.');
  };
  /** One side of the changes. The heading, not a letter's column, says which. */
  const group = (title: string, hint: string, changes: Change[], side: 'staged' | 'unstaged' | 'conflict') => {
    const row = (op: string, label: string, path: string) => (
      <button className="btn" disabled={busy} aria-label={`${label} ${path}`} onClick={() => void act(op, path)}>
        {label}
      </button>
    );
    const menu = (path: string): MenuItem[] => {
      const does = (label: string, op: string): MenuItem => ({ label, disabled: busy, run: () => void act(op, path) });
      return file_change_menu(path, [
        does('View changes', side === 'staged' ? 'cached' : 'diff'),
        side === 'staged' ? does('Unstage', 'unstage') : does('Stage', 'stage'),
        { label: 'Stage or unstage parts', disabled: busy, run: () => void load_parts(path) },
        { label: 'Locate on the map', run: () => locate(path) },
      ]);
    };
    return (
      <section className={`git-group git-group--${side}`} aria-label={title}>
        <h2>
          {title} <span className="git-group__count">{changes.length}</span>
        </h2>
        <p className="muted">{changes.length ? hint : 'None.'}</p>
        {side === 'unstaged' && changes.length > 1 && (
          <p>
            <button
              className="btn"
              disabled={busy}
              title="Guardian asks once and names every file"
              onClick={() => void act('stage-all')}
            >
              Stage all
            </button>
          </p>
        )}
        <ul>
          {changes.map(({ path, what }) => (
            <li key={path} data-ctx onContextMenu={(e) => open_from_event(e, path, menu(path))}>
              <code>{path}</code> <span className="git-group__what">{what}</span>
              <span className="git-group__actions">
                {side === 'staged' ? row('cached', 'View', path) : row('diff', 'View', path)}
                {side === 'staged' ? row('unstage', 'Unstage', path) : row('stage', 'Stage', path)}
                <button
                  className="btn"
                  disabled={busy}
                  aria-label={`Parts of ${path}`}
                  aria-expanded={parts?.path === path}
                  onClick={() => (parts?.path === path ? set_parts(null) : void load_parts(path))}
                >
                  Parts
                </button>
                <button className="btn" aria-label={`Locate ${path}`} onClick={() => locate(path)}>
                  Locate
                </button>
              </span>
              {/* A file on both sides opens its parts once, under the first. */}
              {(side !== 'unstaged' || !staged.some((f) => f.path === path)) && parts_of(path)}
            </li>
          ))}
        </ul>
      </section>
    );
  };
  const argument = (placeholder: string) => (
    <input
      aria-label="Operation argument"
      value={value}
      onChange={(e) => edit(e.target.value)}
      placeholder={placeholder}
    />
  );
  const branches = (
    <>
      <p>
        New worktrees use a new branch and sibling directory spectra-<em>branch</em>. Remove worktree deletes that
        sibling directory only when it has no uncommitted or untracked files; the branch is kept.
      </p>
      <div>
        {['create', 'branch', 'switch', 'worktree'].map((op) => button(op, value))}
        {button('worktree-remove', value, 'Remove worktree')}
      </div>
    </>
  );
  const remotes = (
    <>
      <p>Origin · pull fast-forward only · push current feature branch</p>
      <div>{['fetch', 'pull', 'push'].map((op) => button(op))}</div>
      <p>
        GitHub CLI · authenticate with gh auth login outside Spectra. List pull requests to verify association before
        writes. They target the repository&apos;s default branch; push first. Each remote write is checked with the
        remote or GitHub afterwards.
      </p>
    </>
  );
  if (step === 'checks') return <ReviewChecks repoId={repoId} />;
  return (
    <>
      {!page && (
        <button
          className="btn btn--ghost"
          aria-expanded={open}
          onClick={() => {
            toggle(!open);
          }}
        >
          Git
        </button>
      )}
      {open && (
        <section className={`git-panel${page ? ' git-panel--page' : ''}`} aria-label="Source control">
          <header>
            <strong>
              Source control · {repo?.name}
              {repo?.isGit && ` · ${repo.branch ?? 'detached'}`}
            </strong>
            {!page && (
              <button
                className="btn"
                onClick={() => toggle(false)}
              >
                Close
              </button>
            )}
          </header>
          <small>
            {repo && shown_path(repo.root)} · Only run Git in trusted repositories. Local hooks and configuration apply. Refresh after
            external edits.
          </small>
          {step && unread && (
            <p className="tone-error" role="alert">
              Git status could not be read: {unread}
            </p>
          )}
          {(!step || step === 'changes') && (
            <>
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
              {conflicts.length > 0 &&
                group('Conflicts', 'Resolve these in the editor before staging.', conflicts, 'conflict')}
            </>
          )}
          {files &&
            (!step || step === 'changes' || step === 'commit') &&
            group('Staged', 'What the next commit will contain.', staged, 'staged')}
          {files && (!step || step === 'changes') && group('Not staged', 'Left out of the next commit.', unstaged, 'unstaged')}

          {(!step || step === 'commit') && (
            <>
              <textarea
                aria-label="Commit message"
                placeholder="Commit message"
                value={message}
                onChange={(e) => compose(e.target.value)}
              />
              {button('review', '', 'Review staged')}
              {review && message.trim() && button('commit', message)}
              {step && !(review && message.trim()) && (
                <p className="muted">To commit: write a message, then review what is staged.</p>
              )}
            </>
          )}
          {!step && (
            <details>
              <summary>Branches, worktrees &amp; GitHub</summary>
              {argument('Root filename, branch, PR number, PR title or reviewer')}
              {branches}
              {remotes}
              <div>{['prs', 'runs', 'rules', 'protection'].map((op) => button(op))}</div>
              <div>{['pr', 'patch', 'comments', 'checks', 'create-pr', 'reviewer'].map((op) => button(op, value))}</div>
            </details>
          )}
          {step === 'changes' && (
            <details>
              <summary>Branches and worktrees</summary>
              {argument('Root filename or branch')}
              {branches}
            </details>
          )}
          {step === 'pr' && (
            <section className="review__card" aria-label="Pull request">
              <h2>Pull request</h2>
              {remotes}
              <div>{button('prs')}</div>
              {argument('PR number, PR title or reviewer')}
              <div>{['create-pr', 'pr', 'patch', 'comments', 'reviewer'].map((op) => button(op, value))}</div>
            </section>
          )}
          {step === 'ready' && (
            <ReadyToMerge
              repoId={repoId}
              conflicts={files && !unread ? conflicts.length : null}
              changed={
                files && !unread ? new Set([...conflicts, ...staged, ...unstaged].map((f) => f.path)).size : null
              }
            >
              {argument('PR number')}
              <div>
                {button('checks', value)}
                {['runs', 'rules', 'protection'].map((op) => button(op))}
              </div>
            </ReadyToMerge>
          )}
          <pre role="status">{busy ? 'Working…' : output}</pre>
        </section>
      )}
    </>
  );
}
