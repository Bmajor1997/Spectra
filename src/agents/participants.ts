import { bridge, type AgentKind } from '../bridge';
import { launch_refused_notice, useNotifications } from '../state/notifications';

interface Provider {
  id: string;
  symbol: string;
  protocol: 'native' | 'acp';
  capabilities: readonly string[];
  start(
    repo: string,
    slot: number,
    text: string,
    resume: boolean,
    revision?: [string | null, string | null],
    relayFrom?: number,
    mayEdit?: boolean,
  ): Promise<number>;
}

export class Providers {
  private records = new Map<string, Provider>();
  register(provider: Provider) {
    if (
      !/^[a-z][a-z0-9-]*$/.test(provider.id) ||
      this.records.has(provider.id) ||
      !/^[A-Z]{2,5}$/.test(provider.symbol) ||
      [...this.records.values()].some((p) => p.symbol === provider.symbol)
    )
      throw Error('Invalid or duplicate provider');
    this.records.set(
      provider.id,
      Object.freeze({ ...provider, capabilities: Object.freeze([...provider.capabilities]) }),
    );
  }
  private starting = new Set<string>();
  async dispatch(
    id: string,
    repo: string,
    slot: number,
    text: string,
    resume: boolean,
    revision?: [string | null, string | null],
    relayFrom?: number,
    mayEdit?: boolean,
  ) {
    const adapter = this.require(id, 'prompt');
    if (resume) this.require(id, 'continue');
    if (!repo || !text.trim() || !Number.isSafeInteger(slot) || slot < 1 || slot > 999)
      throw Error('Invalid recipient or prompt');
    const key = JSON.stringify([repo, id, slot]);
    if (this.starting.has(key)) throw Error('Session already starting');
    this.starting.add(key);
    try {
      return await adapter.start(repo, slot, text, resume, revision, relayFrom, ...(mayEdit ? ([true] as const) : []));
    } finally {
      this.starting.delete(key);
    }
  }
  require(id: string, capability: string) {
    const item = this.records.get(id);
    if (!item?.capabilities.includes(capability)) throw Error('Unsupported provider capability');
    return item;
  }
}

export const providers = new Providers();
for (const [id, symbol] of [
  ['claude-code', 'CL'],
  ['codex', 'CX'],
] as const)
  providers.register({
    id,
    symbol,
    protocol: 'native',
    start: (repo, slot, text, resume, revision, relayFrom, ...edit) =>
      bridge.start_agent_run(repo, id, text, resume, slot, revision, relayFrom, ...edit).catch((e: unknown) => {
        // A launch refused at the concurrent run ceiling is resource exhaustion (§31). Guardian's own
        // event gives that notice (guardian/alerts.ts), except for a handoff: there it records a hold,
        // which does not say why.
        if (relayFrom !== undefined)
          useNotifications
            .getState()
            .push(
              launch_refused_notice(repo, `${symbol}-${String(slot).padStart(2, '0')}`, String((e as Error)?.message ?? e)),
            );
        throw e;
      }),
    capabilities: ['prompt', 'stop', 'continue'],
  });

export function participant(agent: AgentKind, slot: number) {
  if (!Number.isSafeInteger(slot) || slot < 1 || slot > 999) throw Error('Invalid session');
  return providers.require(agent, 'prompt').symbol + '-' + String(slot).padStart(2, '0');
}
export const session_address = (repo: string, agent: AgentKind, slot: number) => repo + '/' + participant(agent, slot);

export function overlapping_edits(
  entries: Iterable<[string, { entries: readonly { kind: string; path?: string; text: string; at: number }[] }]>,
  repo: string,
  key: string,
  path: string,
  at: number,
) {
  return [...entries]
    .filter(
      ([other, c]) =>
        other !== key &&
        other.startsWith(repo + '/') &&
        c.entries.some(
          (e) =>
            e.kind === 'file' &&
            e.path === path &&
            /^(create|edit|write|delete|saved) /.test(e.text) &&
            Math.abs(at - e.at) < 300000,
        ),
    )
    .map(([other]) => other.slice(repo.length + 1));
}

export function matches_participant(filter: string, identity: string, status: string, assignment = '') {
  return [identity, status, assignment].join(' ').toLowerCase().includes(filter.trim().toLowerCase());
}
