import { bridge, type AgentKind } from '../bridge';
import { useAgents } from './agents';
import { ATTRIBUTION_MS, capturable, classify, useGenesis, type Change } from './genesis';
import type { useSpectra } from './store';

type Model = NonNullable<ReturnType<typeof useSpectra.getState>['model']>;
const MAX_READS = 32;

/** The agent whose own console reported `path` most recently within the attribution window. */
function reporter(repoId: string, path: string, now: number): Change['by'] {
  let best: { at: number; agent: AgentKind; slot: number } | null = null;
  for (const [key, c] of useAgents.getState().conversations) {
    if (!key.startsWith(repoId + '/')) continue;
    const slot = Number(key.split('-').pop());
    for (let i = c.entries.length - 1; i >= 0; i--) {
      const e = c.entries[i];
      if (now - e.at > ATTRIBUTION_MS) break;
      if (e.path === path && e.speaker !== 'human' && (!best || e.at > best.at)) best = { at: e.at, agent: e.speaker, slot };
    }
  }
  return best && { agent: best.agent, slot: best.slot };
}

/**
 * Record what a rescan changed: compare the reported paths before and after,
 * attribute when an agent reported the same path, and capture current text.
 */
export async function recordGenesis(repoId: string, before: Model | null, after: Model | null, paths: string[]) {
  const now = Date.now();
  let reads = 0;
  const changes: Omit<Change, 'id'>[] = [];
  // A new or removed folder is often reported alone: include what appeared or vanished inside it.
  const all = new Set(paths);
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
