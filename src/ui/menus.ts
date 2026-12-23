import { bridge } from '../bridge';
import type { Subject } from '../agents/contextual';
import { useDiagnostics, type Problem } from '../state/diagnostics';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { agentItems, copyItem, type MenuItem } from './ContextMenu';
import { surfaces } from './operating';

/** Open a file star's source, where the layout shows source panels. */
export function openFile(index: number) {
  const s = useSpectra.getState();
  if (useShell.getState().workspace !== 'explorer' && surfaces(s.prefs.operating).navigation)
    useShell.getState().go('explorer');
  s.focusNode(index);
  if (surfaces(s.prefs.operating).source) s.openSource(index, (repoId, path) => bridge.readSource(repoId, path));
}

/** A file or folder (Navigator row or star). */
export function nodeMenu(index: number): MenuItem[] {
  const s = useSpectra.getState();
  const n = s.model?.nodes[index];
  if (!n) return [];
  const subject: Subject = { kind: n.kind === 'file' ? 'file' : 'folder', path: n.path };
  const items: MenuItem[] =
    n.kind === 'file'
      ? [
          { label: 'View source', run: () => openFile(index), disabled: n.isSymlink, keys: 'Enter' },
          { label: 'Show in space', run: () => s.focusNode(index), keys: 'F' },
        ]
      : [{ label: 'Explore folder', run: () => s.focusNode(index), keys: 'Enter' }];
  if (n.parent !== null) items.push({ label: 'Show the containing folder', run: () => s.focusNode(n.parent!) });
  items.push(copyItem('Copy path', n.path || '.'));
  return [...items, ...agentItems(subject)];
}

/** A problem in the Problems panel. */
export function problemMenu(p: Problem): MenuItem[] {
  const d = useDiagnostics.getState();
  const where = `${p.path}${p.line ? `:${p.line}` : ''}`;
  return [
    { label: 'Go to the location', run: () => d.goTo(p) },
    copyItem('Copy message', p.message),
    copyItem('Copy location', where),
    { label: 'Dismiss', run: () => d.dismiss(p.id), hint: 'not marked resolved' },
    ...agentItems({
      kind: 'error',
      message: p.message,
      path: p.path || undefined,
      line: p.line ?? undefined,
      source: p.source.kind === 'check' ? 'check' : undefined,
    }),
  ];
}

/** The code selected in the editor (or the cursor's line). */
export function codeMenu(path: string, startLine: number, endLine: number, text: string): MenuItem[] {
  return [
    copyItem('Copy location', `${path}:${startLine}`),
    ...agentItems({ kind: 'code', path, startLine, endLine, text }),
  ];
}
