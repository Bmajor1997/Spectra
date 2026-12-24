import { beforeEach, describe, expect, it } from 'vitest';
import { Conversation } from '../agents/conversation';
import { useAgents } from '../state/agents';
import { useGuardian, type GuardianSnapshot } from '../state/guardian';
import { may_share_run } from './menus';

const report = (incidents: unknown[] = []) =>
  ({ incidents, active: [], stopped: false, paused: false }) as unknown as GuardianSnapshot;

describe('handing on what an agent said', () => {
  beforeEach(() => {
    const c = new Conversation();
    c.prompt(7, 'r1', 'claude-code', 'do it');
    useAgents.setState({ conversations: new Map([['r1/CL-01', c]]) });
  });

  it('needs a report of Guardian that does not hold the session', () => {
    const { set } = useGuardian.getState();
    set('r1', report());
    expect(may_share_run('r1', 7)).toBe(true);
    expect(may_share_run('r1', 8)).toBe(false); // no session known for that run
    set('r1', report([[{ provider: 'claude-code', slot: 1 }, 'why']]));
    expect(may_share_run('r1', 7)).toBe(false);
    set('r1', null, true);
    expect(may_share_run('r1', 7)).toBe(false);
    set('r1', null); // not read yet
    expect(may_share_run('r1', 7)).toBe(false);
    set('r2', report()); // another repository's
    expect(may_share_run('r1', 7)).toBe(false);
  });
});
