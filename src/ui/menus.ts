import { bridge, type AgentKind, type TimelineEntry } from '../bridge';
import { handOverDraft, type Subject } from '../agents/contextual';
import { AGENT_NAME } from '../agents/conversation';
import { stateText, type Presence } from '../agents/presence';
import { useCenter, type Section } from '../guardian/center';
import { changedBy } from '../guardian/incidents';
import { useAgents } from '../state/agents';
import { askTask, canIsolate, excerptOf, useAsks } from '../state/asks';
import { useDiagnostics, type Problem } from '../state/diagnostics';
import { standing, useGuardian } from '../state/guardian';
import { parseSessionKey } from '../state/globalSearch';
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
  if (surfaces(s.prefs.operating).source) void s.openSource(index, (repoId, path) => bridge.readSource(repoId, path));
}

/** Open a file and its isolated task, ready for an objective. */
export function openIsolatedTask(path: string) {
  const at = useSpectra.getState().model?.byPath.get(path);
  if (at === undefined) return;
  // Ambient and Compact show no source.
  withNavigation();
  if (useSpectra.getState().source?.path !== path || useShell.getState().workspace !== 'explorer') openFile(at);
  askTask(path);
}

/** Guardian's review of an excerpt, in which nothing runs, with the selection in its box if that fits. */
export function openExcerptReview(text = '') {
  openGuardian('Agent Monitoring');
  useAsks.setState({ excerpt: excerptOf(text) });
}

/** The ways to ask that keep the agent away from the repository, for a menu. */
function saferItems(path: string | undefined, text = ''): MenuItem[] {
  const why = bridge.canRunAgents ? undefined : 'needs the desktop app';
  return [
    { separator: true },
    { heading: 'Without access to this repository' },
    ...(canIsolate(path)
      ? [{ label: 'Isolated task on this file…', disabled: !!why, hint: why, run: () => openIsolatedTask(path) }]
      : []),
    { label: 'Cloud review of an excerpt…', disabled: !!why, hint: why ?? 'nothing runs', run: () => openExcerptReview(text) },
  ];
}

/** The file's source view, showing what changed in it. */
const showChanges = (index: number) => {
  const s = useSpectra.getState();
  const path = s.model?.nodes[index]?.path;
  if (path === undefined) return;
  if (s.source?.path !== path || useShell.getState().workspace !== 'explorer') openFile(index);
  s.compare(path); // last: opening a file shows its text
};

/** Whether what a session said may be passed on: only while Guardian's report is here and does not hold it. */
function mayPassOn(key: string): boolean {
  const at = key.lastIndexOf('/');
  const { repo, snapshot } = useGuardian.getState();
  return !!snapshot && repo === key.slice(0, at) && !standing(snapshot).quarantined.has(key.slice(at + 1));
}

/** The same for the session whose run found a problem; not when that session is not known. */
export function mayHandOn(repoId: string, run: number): boolean {
  for (const [key, c] of useAgents.getState().conversations)
    if (key.slice(0, key.lastIndexOf('/')) === repoId && c.runs.has(run)) return mayPassOn(key);
  return false;
}

/** The other agent a failed run can be handed to: never what Guardian holds, and never sent by itself. */
export function handOver(key: string, run: number): MenuItem[] {
  const c = useAgents.getState().conversations.get(key);
  const info = c?.runs.get(run);
  if (!c || info?.status !== 'failed' || !bridge.canRunAgents) return [];
  const id = key.slice(key.lastIndexOf('/') + 1);
  if (!mayPassOn(key)) return [];
  const of = c.entries.filter((e) => e.runId === run);
  const to: AgentKind = info.agent === 'codex' ? 'claude-code' : 'codex';
  return [
    {
      label: `Hand to ${AGENT_NAME[to]}…`,
      hint: 'as a draft',
      run: () => {
        if (!mayPassOn(key)) return; // held since this was shown
        withNavigation();
        useAgents.getState().askAbout(
          to,
          handOverDraft({
            who: `${AGENT_NAME[info.agent]} ${id}`,
            run,
            asked: of.find((e) => e.kind === 'prompt')?.text ?? null,
            error: of.filter((e) => e.kind === 'error').at(-1)?.text ?? null,
            changed: changedBy(c, run),
          }),
        );
      },
    },
  ];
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
          { label: 'What changed', run: () => showChanges(index), disabled: n.isSymlink },
          { label: 'Show in space', run: () => s.focusNode(index), keys: 'F' },
        ]
      : [{ label: 'Explore folder', run: () => s.focusNode(index), keys: 'Enter' }];
  if (n.parent !== null) items.push({ label: 'Show the containing folder', run: () => s.focusNode(n.parent!) });
  items.push(copyItem('Copy path', n.path || '.'));
  return [...items, ...agentItems(subject), ...(n.kind === 'file' ? saferItems(n.path) : [])];
}

/** A problem in the Problems panel. */
export function problemMenu(p: Problem): MenuItem[] {
  const d = useDiagnostics.getState();
  const where = `${p.path}${p.line ? `:${p.line}` : ''}`;
  return [
    { label: 'Go to the location', run: () => d.goTo(p) },
    copyItem('Copy message', p.message),
    copyItem('Copy location', where),
    { label: 'Dismiss', run: () => d.dismiss(p.id), hint: p.security ? 'the risk stays open' : 'not marked resolved' },
    ...agentItems({
      kind: 'error',
      message: p.message,
      path: p.path || undefined,
      line: p.line ?? undefined,
      source: p.source.kind === 'check' ? 'check' : undefined,
    }),
  ];
}

/** A changed file, in Review and in History. `first`: what its row offers. */
export function fileChangeMenu(path: string, first: MenuItem[] = []): MenuItem[] {
  const s = useSpectra.getState();
  const index = s.model?.byPath.get(path);
  const file = index !== undefined && s.model!.nodes[index].kind === 'file' && !s.model!.nodes[index].isSymlink;
  return [
    ...first,
    ...(file
      ? [
          { label: 'View source', run: () => openFile(index) },
          { label: 'What changed', run: () => showChanges(index) },
        ]
      : []),
    copyItem('Copy path', path),
    ...agentItems({ kind: 'file', path }),
  ];
}

/** Something that happened, in History. */
export function eventMenu(e: TimelineEntry): MenuItem[] {
  const repoId = useSpectra.getState().repoId ?? '';
  const who = parseSessionKey(`${repoId}/${e.actor}`, repoId);
  const items: MenuItem[] = [];
  if (who)
    items.push({
      label: `Open ${e.actor}`,
      run: () => {
        withNavigation();
        useAgents.getState().openSession(who.agent, who.slot);
      },
    });
  if (e.event === 'commit') items.push(copyItem('Copy commit id', e.summary.split(' ')[0]));
  items.push(copyItem('Copy this entry', `${new Date(e.atMs).toLocaleString()} · ${e.actor} · ${e.outcome} · ${e.summary}`));
  return e.path ? fileChangeMenu(e.path, items) : items;
}

/** The code selected in the editor (or the cursor's line). */
export function codeMenu(path: string, startLine: number, endLine: number, text: string): MenuItem[] {
  return [
    copyItem('Copy location', `${path}:${startLine}`),
    ...agentItems({ kind: 'code', path, startLine, endLine, text }),
    ...saferItems(path, text),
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

export function openGuardian(section: Section = 'Overview', incident?: string) {
  withNavigation();
  useCenter.getState().go(section, incident);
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
      ? [{ label: 'Show the incident in Guardian', run: () => openGuardian('Threats and Incidents', p.id) }]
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
    ...(p.state === 'failed'
      ? handOver(p.key, [...(useAgents.getState().conversations.get(p.key)?.runs.keys() ?? [])].at(-1) ?? -1)
      : []),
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
export function guardianMenu(first: Section, incident?: string): MenuItem[] {
  const pages: Section[] = [
    first,
    'Overview',
    'Authorizations',
    'Threats and Incidents',
    'Quarantine and Recovery',
    'Agent Monitoring',
  ];
  return [...new Set(pages)].map((section) => ({
    label: section,
    run: () => openGuardian(section, section === first ? incident : undefined),
  }));
}
