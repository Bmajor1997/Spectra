import { create } from 'zustand';
import { bridge, type AgentKind, type CheckEnded, type CiReport, type Diagnostic } from '../bridge';
import type { SceneModel } from '../scene/model';
import { surfaces } from '../ui/operating';
import { useSpectra } from './store';
import { useShell } from './shell';

/**
 * Where a problem comes from. Every problem rests on evidence Spectra
 * observed: a check the user ran, a tool failure an agent reported in its
 * own session stream, GitHub CI for the commit at HEAD, or git's own conflict status. Nothing is inferred
 * from who edited a file last.
 */
type ProblemSource =
  | { kind: 'check'; command: string; runId: number }
  | { kind: 'ci'; repo: string; sha: string }
  | { kind: 'agent'; agent: AgentKind; runId: number; tool: string }
  | { kind: 'git' };

export interface Problem extends Diagnostic {
  id: string;
  source: ProblemSource;
  /** Date.now() when observed. */
  at: number;
}

export interface CheckRun {
  runId: number;
  command: string;
  startedAt: number;
  result: CheckEnded | null;
}

/** Most saved check commands per repository. */
const MAX_COMMANDS = 8;
const commandsKey = (root: string) => `spectra.checks.v1:${root}`;

function loadCommands(root: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(commandsKey(root)) ?? '[]');
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string').slice(0, MAX_COMMANDS) : [];
  } catch {
    return [];
  }
}

const problemId = (p: Omit<Problem, 'id' | 'at'>) =>
  [
    p.source.kind === 'check'
      ? `check:${p.source.command}`
      : p.source.kind === 'agent'
        ? `agent:${p.source.agent}`
        : p.source.kind === 'ci'
          ? `ci:${p.source.sha}`
          : 'git',
    p.path,
    p.line ?? '',
    p.column ?? '',
    p.severity,
    p.message,
    p.code ?? '',
  ].join('|');

/**
 * Replace the problems a command reported last time with its new result.
 * Returns the new list and the paths whose problems from this command went
 * away (a re-run that no longer reports them is a verified resolution).
 */
export function mergeCheck(prev: Problem[], result: CheckEnded, at = Date.now()): { next: Problem[]; cleared: string[] } {
  const mine = (p: Problem) => p.source.kind === 'check' && p.source.command === result.command;
  const before = new Set(prev.filter((p) => mine(p) && !p.security).map((p) => p.path));
  const fresh: Problem[] = result.diagnostics.map((d) => {
    const base = { ...d, source: { kind: 'check' as const, command: result.command, runId: result.runId } };
    return { ...base, id: problemId(base), at };
  });
  // A stopped or timed-out run proves nothing: keep what was known.
  if (result.timedOut || result.exitCode === null || (result.exitCode !== 0 && fresh.length === 0)) return { next: prev, cleared: [] };
  if (result.diagnosticsIncomplete) {
    const reported = new Set(fresh.map(p => p.id));
    return { next: [...prev.filter(p => !reported.has(p.id)), ...fresh], cleared: [] };
  }
  const after = new Set(fresh.filter((p) => !p.security).map((p) => p.path));
  return { next: [...prev.filter((p) => !mine(p)), ...fresh], cleared: [...before].filter((p) => !after.has(p)) };
}

/**
 * Replace CI problems with a new CI report for HEAD. Only a report whose
 * checks have all completed replaces earlier CI problems: what it no longer
 * reports, GitHub CI verified on that commit. While any check is still
 * queued or running, new findings are added and nothing is cleared.
 */
export function mergeCi(prev: Problem[], report: CiReport, at = Date.now()): { next: Problem[]; cleared: string[] } {
  const ci = (p: Problem) => p.source.kind === 'ci';
  const fresh: Problem[] = report.diagnostics.map((d) => {
    const base = { ...d, source: { kind: 'ci' as const, repo: report.repo, sha: report.sha } };
    return { ...base, id: problemId(base), at };
  });
  if (report.pending > 0 || report.total === 0) {
    const have = new Set(prev.map((p) => p.id));
    return { next: [...prev, ...fresh.filter((p) => !have.has(p.id))], cleared: [] };
  }
  const after = new Set(fresh.map((p) => p.path));
  const cleared = [...new Set(prev.filter(ci).map((p) => p.path))].filter((p) => !after.has(p));
  return { next: [...prev.filter((p) => !ci(p)), ...fresh], cleared };
}

/** Errors first, then warnings, then notes; by path and line within each. */
export function sortProblems(list: Problem[]): Problem[] {
  const rank = { error: 0, warning: 1, note: 2 } as const;
  return [...list].sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      a.path.localeCompare(b.path) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.column ?? 0) - (b.column ?? 0),
  );
}

/** A note is not shown on the map, and a security finding is shown as a risk (state/risks), not as an error. */
const marksStar = (p: Problem) => p.severity !== 'note' && !p.security;

/** Worst problem per folder above each problem's star. */
export function problemsBelow(model: SceneModel, list: Problem[]): Map<number, 'warning' | 'error'> {
  const out = new Map<number, 'warning' | 'error'>();
  for (const p of list) {
    if (p.severity === 'note' || p.security) continue;
    const i = model.byPath.get(p.path);
    if (i === undefined) continue;
    for (let a = model.nodes[i].parent; a !== null; a = model.nodes[a].parent) {
      if (out.get(a) === 'error' || out.get(a) === p.severity) break;
      out.set(a, p.severity);
    }
  }
  return out;
}

interface DiagnosticsState {
  /** Problems per repository (by repoId). */
  problems: Map<string, Problem[]>;
  version: number;
  /** The last GitHub CI report per repository. */
  ci: Map<string, CiReport>;
  /** Load GitHub CI results for HEAD (Guardian asks first). */
  loadCi(): Promise<void>;
  /** Check runs per repository: the running ones and the last result per command. */
  runs: Map<string, CheckRun[]>;
  commands: string[];
  panelOpen: boolean;
  selected: string | null;
  /** Ask the source panel to show a location (consumed by SourcePanel). */
  /** `mark: false` moves to the line without the highlight (the debugger marks its own line). */
  reveal: { path: string; line: number; column: number; seq: number; mark?: boolean } | null;

  setPanel(open: boolean): void;
  forRepo(repoId: string | null): Problem[];
  runCheck(command: string): Promise<void>;
  stopCheck(runId: number): Promise<void>;
  forgetCommand(command: string): void;
  checkEnded(e: CheckEnded): void;
  agentFailed(repoId: string, path: string, agent: AgentKind, runId: number, tool: string): void;
  agentResolved(repoId: string, path: string, agent: AgentKind, tool: string, runId: number): void;
  /** Re-read git conflicts and re-apply problems to the stars (repository opened or rescanned). */
  syncRepository(): void;
  dismiss(id: string): void;
  /** Fly to the problem's star, open the file and highlight the location. */
  goTo(p: Problem): void;
  /** Open a file and reveal a line (search results and other jumps). */
  showAt(path: string, line: number, column: number, mark?: boolean): void;
  /** Move through problems in order (F8 / Shift+F8). */
  step(dir: 1 | -1): void;
}

let revealSeq = 0;
const NONE: Problem[] = [];

/**
 * Run bookkeeping outside React state. Run IDs come from one counter in the
 * native process, so a higher ID is always the newer run.
 *  - `latest`: the newest run started per repository and command. A result
 *    from an older run of the same command is superseded and ignored.
 *  - `early`: results that arrived before `runCheck` learned their run ID
 *    (a fast check can end before the start call returns).
 */
const latest = new Map<string, number>();
const early = new Map<number, CheckEnded>();
const MAX_EARLY = 32;
const runKey = (repoId: string, command: string) => `${repoId}\n${command}`;

/** Whether a newer run of the same check has started, so this result is stale. */
export function isSuperseded(e: Pick<CheckEnded, 'repoId' | 'command' | 'runId'>): boolean {
  const newest = latest.get(runKey(e.repoId, e.command));
  return newest !== undefined && e.runId < newest;
}

export const useDiagnostics = create<DiagnosticsState>((set, get) => {
  /** Update star states for `paths` from the remaining problems. */
  function applyToStars(repoId: string, paths: Iterable<string>, resolved: Iterable<string> = []) {
    const spectra = useSpectra.getState();
    if (spectra.repoId !== repoId || !spectra.model) return;
    const list = get().problems.get(repoId) ?? [];
    for (const path of paths) {
      const mine = list.filter((p) => p.path === path && marksStar(p));
      if (mine.length) spectra.recordActivity(path, mine.some((p) => p.severity === 'error') ? 'error' : 'warning');
    }
    for (const path of resolved) if (!list.some((p) => p.path === path && marksStar(p))) spectra.recordActivity(path, 'resolved');
    spectra.activity.setBelow(problemsBelow(spectra.model, list));
    useSpectra.setState((s) => ({ activityVersion: s.activityVersion + 1 }));
  }

  function update(repoId: string, next: Problem[]) {
    const problems = new Map(get().problems);
    problems.set(repoId, sortProblems(next));
    set((s) => ({ problems, version: s.version + 1 }));
  }

  return {
    ci: new Map(),
    async loadCi() {
      const repoId = useSpectra.getState().repoId;
      if (!repoId) return;
      const api = await import('@tauri-apps/api/core');
      const report = await api.invoke<CiReport>('ci_failures', { repoId });
      const ci = new Map(get().ci);
      ci.set(repoId, report);
      set({ ci });
      const { next, cleared } = mergeCi(get().forRepo(repoId), report);
      update(repoId, next);
      applyToStars(
        repoId,
        report.diagnostics.map((d) => d.path),
        cleared,
      );
    },
    problems: new Map(),
    version: 0,
    runs: new Map(),
    commands: [],
    panelOpen: false,
    selected: null,
    reveal: null,

    setPanel: (panelOpen) => set({ panelOpen }),
    forRepo: (repoId) => (repoId ? (get().problems.get(repoId) ?? NONE) : NONE),

    async runCheck(command) {
      const { repoId, model } = useSpectra.getState();
      const cmd = command.trim();
      if (!repoId || !model) throw new Error('Open a repository first.');
      const runId = await bridge.runCheck(repoId, cmd);
      const root = model.scene.repo.root;
      const commands = [cmd, ...get().commands.filter((c) => c !== cmd)].slice(0, MAX_COMMANDS);
      localStorage.setItem(commandsKey(root), JSON.stringify(commands));
      const runs = new Map(get().runs);
      const mine = (runs.get(repoId) ?? []).filter((r) => r.command !== cmd);
      runs.set(repoId, [{ runId, command: cmd, startedAt: Date.now(), result: null }, ...mine]);
      latest.set(runKey(repoId, cmd), Math.max(runId, latest.get(runKey(repoId, cmd)) ?? 0));
      set({ runs, commands });
      const ended = early.get(runId);
      if (ended) {
        early.delete(runId);
        get().checkEnded(ended);
      }
    },
    async stopCheck(runId) {
      await bridge.stopCheck(runId);
    },
    forgetCommand(command) {
      const root = useSpectra.getState().model?.scene.repo.root;
      const commands = get().commands.filter((c) => c !== command);
      if (root) localStorage.setItem(commandsKey(root), JSON.stringify(commands));
      set({ commands });
    },
    checkEnded(e) {
      // Superseded by a newer run of the same command: its result is stale.
      if (isSuperseded(e)) return;
      if (!(get().runs.get(e.repoId) ?? []).some((r) => r.runId === e.runId)) {
        // Not registered yet: keep it until runCheck records this run ID.
        early.set(e.runId, e);
        if (early.size > MAX_EARLY) early.delete(early.keys().next().value as number);
        return;
      }
      const runs = new Map(get().runs);
      runs.set(
        e.repoId,
        (runs.get(e.repoId) ?? []).map((r) => (r.runId === e.runId ? { ...r, result: e } : r)),
      );
      set({ runs });
      const { next, cleared } = mergeCheck(get().forRepo(e.repoId), e);
      update(e.repoId, next);
      applyToStars(
        e.repoId,
        e.diagnostics.map((d) => d.path),
        cleared,
      );
    },
    agentFailed(repoId, path, agent, runId, tool) {
      const base = {
        path,
        line: null,
        column: null,
        severity: 'error' as const,
        message: `${tool} failed`,
        code: null,
        source: { kind: 'agent' as const, agent, runId, tool },
      };
      const p: Problem = { ...base, id: problemId(base), at: Date.now() };
      update(repoId, [
        ...get()
          .forRepo(repoId)
          .filter((q) => q.id !== p.id),
        p,
      ]);
      applyToStars(repoId, [path]);
    },
    agentResolved(repoId, path, agent, tool, runId) {
      const prev = get().forRepo(repoId);
      const next = prev.filter((p) => !(p.path === path && p.source.kind === 'agent' && p.source.agent === agent && p.source.tool === tool && p.source.runId === runId));
      if (next.length === prev.length) return;
      update(repoId, next);
      applyToStars(repoId, [], [path]);
    },
    syncRepository() {
      const { repoId, model } = useSpectra.getState();
      if (!repoId || !model) return;
      const conflicts: Problem[] = model.nodes
        .filter((n) => n.change === 'conflicted')
        .map((n) => {
          const base = {
            path: n.path,
            line: null,
            column: null,
            severity: 'error' as const,
            message: 'Unresolved merge conflict',
            code: null,
            source: { kind: 'git' as const },
          };
          return { ...base, id: problemId(base), at: Date.now() };
        });
      const prev = get().forRepo(repoId);
      const gone = prev.filter((p) => p.source.kind === 'git' && !conflicts.some((c) => c.path === p.path)).map((p) => p.path);
      update(repoId, [...prev.filter((p) => p.source.kind !== 'git'), ...conflicts]);
      set({ commands: loadCommands(model.scene.repo.root) });
      const list = get().forRepo(repoId);
      applyToStars(
        repoId,
        list.map((p) => p.path),
        gone,
      );
    },
    dismiss(id) {
      const repoId = useSpectra.getState().repoId;
      if (!repoId) return;
      const prev = get().forRepo(repoId);
      const p = prev.find((q) => q.id === id);
      if (!p) return;
      update(
        repoId,
        prev.filter((q) => q.id !== id),
      );
      // Dismissing is not a resolution: the star simply stops showing it.
      const spectra = useSpectra.getState();
      const i = spectra.repoId === repoId ? spectra.model?.byPath.get(p.path) : undefined;
      if (
        i !== undefined &&
        !get()
          .forRepo(repoId)
          .some((q) => q.path === p.path && marksStar(q))
      )
        spectra.activity.forget(i);
      applyToStars(repoId, [p.path]);
    },
    goTo(p) {
      // Problems are shown in space: leave any workspace page for Live Explorer.
      if (useShell.getState().workspace !== 'explorer') useShell.getState().go('explorer');
      const spectra = useSpectra.getState();
      const i = spectra.model?.byPath.get(p.path);
      set({ selected: p.id });
      if (i === undefined) return;
      spectra.focusNode(i);
      spectra.select(i);
      void spectra.openSource(i, (repoId, path) => bridge.readSource(repoId, path));
      if (p.line) set({ reveal: { path: p.path, line: p.line, column: p.column ?? 1, seq: ++revealSeq } });
    },
    showAt(path, line, column, mark = true) {
      const spectra = useSpectra.getState();
      const i = spectra.model?.byPath.get(path);
      if (i === undefined) return;
      // Ambient and Compact hide the source column: switch to Workspace so the result shows.
      if (!surfaces(spectra.prefs.operating).source) spectra.setPrefs({ operating: 'workspace' });
      // Pages and Communication hide the source: a jump the user asked for leaves them. The debugger
      // (`mark: false`) also comes here when a program pauses, which must not take a page away.
      if (mark && useShell.getState().workspace !== 'explorer') useShell.getState().go('explorer');
      spectra.select(i);
      void spectra.openSource(i, (repoId, file) => bridge.readSource(repoId, file));
      set({ reveal: { path, line, column, seq: ++revealSeq, mark } });
    },
    step(dir) {
      const list = get().forRepo(useSpectra.getState().repoId);
      if (!list.length) return;
      const at = list.findIndex((p) => p.id === get().selected);
      const next = list[(at + dir + list.length) % list.length] ?? list[0];
      get().goTo(next);
    },
  };
});

/** Connect check results and repository changes to the diagnostics store (call once). */
export function connectDiagnostics(): () => void {
  const offCheck = bridge.onCheckEnded((e) => useDiagnostics.getState().checkEnded(e));
  let model = useSpectra.getState().model;
  const offModel = useSpectra.subscribe((s) => {
    if (s.model !== model) {
      model = s.model;
      useDiagnostics.getState().syncRepository();
    }
  });
  useDiagnostics.getState().syncRepository();
  return () => {
    offCheck();
    offModel();
  };
}
