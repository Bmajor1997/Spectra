import { bridge, type AgentKind, type TimelineEntry } from '../bridge';
import { hand_over_draft, type Subject } from '../agents/contextual';
import { AGENT_NAME } from '../agents/conversation';
import { state_text, type Presence } from '../agents/presence';
import { useCenter, type Section } from '../guardian/center';
import { changed_by } from '../guardian/incidents';
import { useAgents } from '../state/agents';
import { ask_task, can_isolate, excerpt_of, useAsks } from '../state/asks';
import { useDiagnostics, type Problem } from '../state/diagnostics';
import { standing, useGuardian } from '../state/guardian';
import { parse_session_key } from '../state/globalSearch';
import { shown_workspace } from '../state/lens';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { agent_items, copy_item, type MenuItem } from './ContextMenu';
import { surfaces } from './operating';

/** Open a file star's source, where the layout shows source panels. */
export function open_file(index: number) {
  const s = useSpectra.getState();
  if (useShell.getState().workspace !== 'explorer' && surfaces(s.prefs.operating).navigation)
    useShell.getState().go('explorer');
  s.focus_node(index);
  if (surfaces(s.prefs.operating).source) void s.open_source(index, (repoId, path) => bridge.read_source(repoId, path));
}

/** Open a file and its isolated task, ready for an objective. */
export function open_isolated_task(path: string) {
  const at = useSpectra.getState().model?.byPath.get(path);
  if (at === undefined) return;
  // Ambient and Compact show no source.
  with_navigation();
  if (useSpectra.getState().source?.path !== path || useShell.getState().workspace !== 'explorer') open_file(at);
  ask_task(path);
}

/** Guardian's review of an excerpt, in which nothing runs, with the selection in its box if that fits. */
export function open_excerpt_review(text = '') {
  open_guardian('Agent Monitoring');
  useAsks.setState({ excerpt: excerpt_of(text) });
}

/** The ways to ask that keep the agent away from the repository, for a menu. */
function safer_items(path: string | undefined, text = ''): MenuItem[] {
  const why = bridge.canRunAgents ? undefined : 'needs the desktop app';
  return [
    { separator: true },
    { heading: 'Without access to this repository' },
    ...(can_isolate(path)
      ? [{ label: 'Isolated task on this file…', disabled: !!why, hint: why, run: () => open_isolated_task(path) }]
      : []),
    { label: 'Cloud review of an excerpt…', disabled: !!why, hint: why ?? 'nothing runs', run: () => open_excerpt_review(text) },
  ];
}

/** The file's source view, showing what changed in it. */
const show_changes = (index: number) => {
  const s = useSpectra.getState();
  const path = s.model?.nodes[index]?.path;
  if (path === undefined) return;
  if (s.source?.path !== path || useShell.getState().workspace !== 'explorer') open_file(index);
  s.compare(path); // last: opening a file shows its text
};

/** Whether what a session said may be passed on: only while Guardian's report is here and does not hold it. */
function may_share_session(key: string): boolean {
  const at = key.lastIndexOf('/');
  const { repo, snapshot } = useGuardian.getState();
  return !!snapshot && repo === key.slice(0, at) && !standing(snapshot).quarantined.has(key.slice(at + 1));
}

/** The same for the session whose run found a problem; not when that session is not known. */
export function may_share_run(repoId: string, run: number): boolean {
  for (const [key, c] of useAgents.getState().conversations)
    if (key.slice(0, key.lastIndexOf('/')) === repoId && c.runs.has(run)) return may_share_session(key);
  return false;
}

/** The other agent a failed run can be handed to: never what Guardian holds, and never sent by itself. */
export function handover_items(key: string, run: number): MenuItem[] {
  const c = useAgents.getState().conversations.get(key);
  const info = c?.runs.get(run);
  if (!c || info?.status !== 'failed' || !bridge.canRunAgents) return [];
  const id = key.slice(key.lastIndexOf('/') + 1);
  if (!may_share_session(key)) return [];
  const of = c.entries.filter((e) => e.runId === run);
  const to: AgentKind = info.agent === 'codex' ? 'claude-code' : 'codex';
  return [
    {
      label: `Hand to ${AGENT_NAME[to]}…`,
      hint: 'as a draft',
      run: () => {
        if (!may_share_session(key)) return; // held since this was shown
        with_navigation();
        useAgents.getState().ask_about(
          to,
          hand_over_draft({
            who: `${AGENT_NAME[info.agent]} ${id}`,
            run,
            asked: of.find((e) => e.kind === 'prompt')?.text ?? null,
            error: of.filter((e) => e.kind === 'error').at(-1)?.text ?? null,
            changed: changed_by(c, run),
          }),
        );
      },
    },
  ];
}

/** A file or folder (Navigator row or star). */
export function node_menu(index: number): MenuItem[] {
  const s = useSpectra.getState();
  const n = s.model?.nodes[index];
  if (!n) return [];
  const subject: Subject = { kind: n.kind === 'file' ? 'file' : 'folder', path: n.path };
  const items: MenuItem[] =
    n.kind === 'file'
      ? [
          { label: 'View source', run: () => open_file(index), disabled: n.isSymlink, keys: 'Enter' },
          { label: 'What changed', run: () => show_changes(index), disabled: n.isSymlink },
          { label: 'Show in space', run: () => s.focus_node(index), keys: 'F' },
        ]
      : [{ label: 'Explore folder', run: () => s.focus_node(index), keys: 'Enter' }];
  if (n.parent !== null) items.push({ label: 'Show the containing folder', run: () => s.focus_node(n.parent!) });
  items.push(copy_item('Copy path', n.path || '.'));
  return [...items, ...agent_items(subject), ...(n.kind === 'file' ? safer_items(n.path) : [])];
}

/** A problem in the Problems panel. */
export function problem_menu(p: Problem): MenuItem[] {
  const d = useDiagnostics.getState();
  const where = `${p.path}${p.line ? `:${p.line}` : ''}`;
  return [
    { label: 'Go to the location', run: () => d.go_to(p) },
    copy_item('Copy message', p.message),
    copy_item('Copy location', where),
    { label: 'Dismiss', run: () => d.dismiss(p.id), hint: p.security ? 'the risk stays open' : 'not marked resolved' },
    ...agent_items({
      kind: 'error',
      message: p.message,
      path: p.path || undefined,
      line: p.line ?? undefined,
      source: p.source.kind === 'check' ? 'check' : undefined,
    }),
  ];
}

/** A changed file, in Review and in History. `first`: what its row offers. */
export function file_change_menu(path: string, first: MenuItem[] = []): MenuItem[] {
  const s = useSpectra.getState();
  const index = s.model?.byPath.get(path);
  const file = index !== undefined && s.model!.nodes[index].kind === 'file' && !s.model!.nodes[index].isSymlink;
  return [
    ...first,
    ...(file
      ? [
          { label: 'View source', run: () => open_file(index) },
          { label: 'What changed', run: () => show_changes(index) },
        ]
      : []),
    copy_item('Copy path', path),
    ...agent_items({ kind: 'file', path }),
  ];
}

/** Something that happened, in History. */
export function event_menu(e: TimelineEntry): MenuItem[] {
  const repoId = useSpectra.getState().repoId ?? '';
  const who = parse_session_key(`${repoId}/${e.actor}`, repoId);
  const items: MenuItem[] = [];
  if (who)
    items.push({
      label: `Open ${e.actor}`,
      run: () => {
        with_navigation();
        useAgents.getState().open_session(who.agent, who.slot);
      },
    });
  if (e.event === 'commit') items.push(copy_item('Copy commit id', e.summary.split(' ')[0]));
  items.push(copy_item('Copy this entry', `${new Date(e.atMs).toLocaleString()} · ${e.actor} · ${e.outcome} · ${e.summary}`));
  return e.path ? file_change_menu(e.path, items) : items;
}

/** The code selected in the editor (or the cursor's line). */
export function code_menu(path: string, startLine: number, endLine: number, text: string): MenuItem[] {
  return [
    copy_item('Copy location', `${path}:${startLine}`),
    ...agent_items({ kind: 'code', path, startLine, endLine, text }),
    ...safer_items(path, text),
  ];
}

/** Pages need the sidebar layout: from Ambient or Compact, switch to Workspace first. */
export function with_navigation() {
  const s = useSpectra.getState();
  if (!surfaces(s.prefs.operating).navigation) s.set_prefs({ operating: 'workspace' });
}

/** The session's transcript, with its composer, state and Stop: where an agent is looked into. */
export function open_agent(p: Presence) {
  with_navigation();
  useAgents.getState().open_session(p.agent, p.slot);
}

/** Bring the view to the file the agent is at. Only the view: what is open stays open. */
export const show_agent = (p: Presence) => useSpectra.getState().focus_node(p.node, { quiet: true });

export function open_guardian(section: Section = 'Overview', incident?: string) {
  with_navigation();
  useCenter.getState().go(section, incident);
  useShell.getState().go('guardian');
}

/** An agent on the map. */
export function agent_menu(p: Presence, others: readonly Presence[] = []): MenuItem[] {
  const s = useSpectra.getState();
  const node = s.model?.nodes[p.node];
  // Replay shows the past: nothing there can be stopped.
  const run =
    shown_workspace() === 'replay'
      ? undefined
      : useAgents.getState().conversations.get(p.key)?.running().at(-1);
  const guardian: MenuItem[] =
    p.state === 'quarantined'
      ? [{ label: 'Show the incident in Guardian', run: () => open_guardian('Threats and Incidents', p.id) }]
      : p.state === 'blocked'
        ? [{ label: 'Review the held message in Guardian', run: () => open_guardian('Threats and Incidents') }]
        : p.state === 'stopped' || p.state === 'paused' || p.state === 'unknown'
          ? [{ label: 'Open Guardian', run: () => open_guardian('Quarantine and Recovery') }]
          : [];
  return [
    { heading: `${AGENT_NAME[p.agent]} ${p.id} · ${state_text(p)}` },
    {
      label: p.state === 'failed' ? 'Open the session and its error' : 'Open the session',
      run: () => open_agent(p),
      keys: 'Enter',
    },
    ...(p.state === 'failed'
      ? handover_items(p.key, [...(useAgents.getState().conversations.get(p.key)?.runs.keys() ?? [])].at(-1) ?? -1)
      : []),
    ...others.map((o): MenuItem => ({ label: `Open ${o.id}`, hint: state_text(o), run: () => open_agent(o) })),
    { label: 'Show where it is', run: () => show_agent(p), keys: 'F' },
    ...(node?.kind === 'file' && !node.isSymlink ? [{ label: `View ${node.name}`, run: () => open_file(p.node) }] : []),
    {
      label: 'Assignments and handoffs',
      run: () => {
        with_navigation();
        useShell.getState().go('mission');
      },
    },
    ...guardian,
    { separator: true },
    ...(run ? [{ label: `Stop run #${run.runId}`, run: () => void useAgents.getState().stop(run.runId) }] : []),
    copy_item('Copy its name', p.id),
  ];
}

/** Guardian on the map: its own pages, the one it points at first. */
export function guardian_menu(first: Section, incident?: string): MenuItem[] {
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
    run: () => open_guardian(section, section === first ? incident : undefined),
  }));
}
