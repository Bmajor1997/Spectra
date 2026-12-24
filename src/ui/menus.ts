import { bridge } from '../bridge';
import type { Subject } from '../agents/contextual';
import { AGENT_NAME } from '../agents/conversation';
import { stateText, type Presence } from '../agents/presence';
import { useCenter, type Section } from '../guardian/center';
import { useAgents } from '../state/agents';
import { useDiagnostics, type Problem } from '../state/diagnostics';
import { shownWorkspace } from '../state/lens';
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

/** Pages need the sidebar layout: from Ambient or Compact, switch to Workspace first. */
export function withNavigation() {
  const s = useSpectra.getState();
  if (!surfaces(s.prefs.operating).navigation) s.setPrefs({ operating: 'workspace' });
}

/** The session's transcript, with its composer, state and Stop: where an agent is looked into. */
export function openAgent(p: Presence) {
  withNavigation();
  useAgents.getState().openSession(p.agent, p.slot);
}

/** Bring the view to the file the agent is at. Only the view: what is open stays open. */
export const showAgent = (p: Presence) => useSpectra.getState().focusNode(p.node, { quiet: true });

export function openGuardian(section: Section = 'Overview') {
  withNavigation();
  useCenter.getState().go(section);
  useShell.getState().go('guardian');
}

/** An agent on the map. */
export function agentMenu(p: Presence, others: readonly Presence[] = []): MenuItem[] {
  const s = useSpectra.getState();
  const node = s.model?.nodes[p.node];
  // Replay shows the past: nothing there can be stopped.
  const run =
    shownWorkspace() === 'replay'
      ? undefined
      : useAgents.getState().conversations.get(p.key)?.running().at(-1);
  const guardian: MenuItem[] =
    p.state === 'quarantined'
      ? [{ label: 'Show the incident in Guardian', run: () => openGuardian('Threats and Incidents') }]
      : p.state === 'blocked'
        ? [{ label: 'Review the held message in Guardian', run: () => openGuardian('Threats and Incidents') }]
        : p.state === 'stopped' || p.state === 'paused' || p.state === 'unknown'
          ? [{ label: 'Open Guardian', run: () => openGuardian('Quarantine and Recovery') }]
          : [];
  return [
    { heading: `${AGENT_NAME[p.agent]} ${p.id} · ${stateText(p)}` },
    {
      label: p.state === 'failed' ? 'Open the session and its error' : 'Open the session',
      run: () => openAgent(p),
      keys: 'Enter',
    },
    ...others.map((o): MenuItem => ({ label: `Open ${o.id}`, hint: stateText(o), run: () => openAgent(o) })),
    { label: 'Show where it is', run: () => showAgent(p), keys: 'F' },
    ...(node?.kind === 'file' && !node.isSymlink ? [{ label: `View ${node.name}`, run: () => openFile(p.node) }] : []),
    {
      label: 'Assignments and handoffs',
      run: () => {
        withNavigation();
        useShell.getState().go('mission');
      },
    },
    ...guardian,
    { separator: true },
    ...(run ? [{ label: `Stop run #${run.runId}`, run: () => void useAgents.getState().stop(run.runId) }] : []),
    copyItem('Copy its name', p.id),
  ];
}

/** Guardian on the map: its own pages, the one it points at first. */
export function guardianMenu(first: Section): MenuItem[] {
  const pages: Section[] = [
    first,
    'Overview',
    'Authorizations',
    'Threats and Incidents',
    'Quarantine and Recovery',
    'Agent Monitoring',
  ];
  return [...new Set(pages)].map((section) => ({ label: section, run: () => openGuardian(section) }));
}
