import { bridge, type AgentKind } from '../bridge';
import { useAgents } from './agents';
import { ATTRIBUTION_MS, capturable, classify, useGenesis, type Change } from './genesis';
import type { useSpectra } from './store';

type Model = NonNullable<ReturnType<typeof useSpectra.getState>['model']>;
const MAX_READS = 32;
/** Entries that report a file being written, not merely read or listed. */
const WRITE = /^(create|edit|write|delete) /;

/** The agent whose own console reported `path` most recently within the attribution window. */
function reporter(repoId: string, path: string, now: number): Change['by'] {
  let best: { at: number; agent: AgentKind; slot: number } | null = null;
  for (const [key, c] of useAgents.getState().conversations) {
    if (!key.startsWith(repoId + '/')) continue;
    const slot = Number(key.split('-').pop());
    for (let i = c.entries.length - 1; i >= 0; i--) {
      const e = c.entries[i];
      if (now - e.at > ATTRIBUTION_MS) break;
      if (e.at > now) continue; // reported after the change was seen: about a later change
      if (e.kind === 'file' && e.path === path && WRITE.test(e.text) && e.speaker !== 'human' && (!best || e.at > best.at))
        best = { at: e.at, agent: e.speaker, slot };
    }
  }
  return best && { agent: best.agent, slot: best.slot };
}

/**
 * Record what a rescan changed: compare the reported paths before and after,
 * attribute when an agent reported the same path, and capture current text.
 * `more` counts changed paths the watcher reported without names (a large burst).
 */
export function recordGenesis(repoId: string, before: Model | null, after: Model | null, paths: string[], more = 0) {
  // Serialized, and timed and ordered when observed, so a slow read cannot reorder the feed
  // (ids are assigned when each capture is added, in queue order).
  const now = Date.now();
  const run = queue.then(() => capture(repoId, before, after, paths, more, now));
  queue = run.catch(() => {});
  return run;
}

let queue: Promise<unknown> = Promise.resolve();

async function capture(repoId: string, before: Model | null, after: Model | null, paths: string[], more: number, now: number) {
  if (!after || after === before) return;
  let reads = 0;
  const changes: Omit<Change, 'id'>[] = [];
  // A new or removed folder is often reported alone: include what appeared or vanished inside it.
  const all = new Set(paths);
  if (more > 0) {
    // Not every path was named: everything that appeared or vanished is still found by comparing
    // the scenes; edits to files that were not named cannot be, and the feed says so.
    for (const q of after.byPath.keys()) if (!before?.byPath.has(q)) all.add(q);
    if (before) for (const q of before.byPath.keys()) if (!after.byPath.has(q)) all.add(q);
    useGenesis.getState().unlisted(repoId, more);
  }
  for (const p of paths) {
    const inside = p + '/';
    const was = before?.byPath.has(p);
    const is = after?.byPath.has(p);
    if (!was && is) for (const q of after!.byPath.keys()) if (q.startsWith(inside) && !before?.byPath.has(q)) all.add(q);
    if (was && !is) for (const q of before!.byPath.keys()) if (q.startsWith(inside) && !after?.byPath.has(q)) all.add(q);
  }
  for (const path of [...all].sort()) {
    const b = before?.byPath.get(path);
    const a = after?.byPath.get(path);
    const kind = classify(b !== undefined, a !== undefined);
    if (!kind) continue; // ignored or excluded paths
    const node = a !== undefined ? after!.nodes[a] : before!.nodes[b!];
    const folder = node.kind !== 'file';
    if (folder && kind === 'modified') continue; // a folder "changes" whenever its contents do
    const change: Omit<Change, 'id'> = { at: now, repoId, path, folder, kind, by: reporter(repoId, path, now), text: null };
    if (!folder && kind !== 'deleted') {
      if (++reads > MAX_READS) change.note = 'Not captured: too many changes at once';
      else
        try {
          const file = await bridge.readSource(repoId, path);
          const skip = capturable(file.size, file.binary, file.truncated);
          if (skip) change.note = skip;
          else change.text = file.text;
        } catch {
          change.note = 'Could not read the file';
        }
    }
    changes.push(change);
  }
  useGenesis.getState().add(changes);
}
