/**
 * What the title bar's Attention lists first: things that wait for the
 * developer's decision. Each comes from state Spectra already holds; nothing
 * is inferred, and what could not be read is said, not shown as "none".
 */
export interface Decision {
  id: string;
  tone: 'warning' | 'error';
  title: string;
  detail: string;
  /** The incident it leads to. */
  incident?: string;
  to: 'approvals' | 'incidents' | 'guardian' | 'handoffs' | 'review';
}

export interface AttentionInput {
  /** Approvals Guardian has open; null when they could not be read. */
  approvals: { title: string; risk: string; initiator: string; expiresInMs: number }[] | null;
  /** Relay handoffs waiting for approval. */
  handoffs: number;
  alerts: { tone: 'warning' | 'error'; text: string; incident?: string }[];
  heldTalks: number;
  conflicts: number;
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Most pressing first: approvals expire, then what Guardian stopped, then what waits quietly. */
export function pending_decisions(i: AttentionInput): Decision[] {
  return [
    ...[...(i.approvals ?? [])]
      .sort((a, b) => a.expiresInMs - b.expiresInMs)
      .map(
        (p, n): Decision => ({
          id: `approval-${n}`,
          tone: p.risk === 'moderate' ? 'warning' : 'error',
          title: p.title,
          detail: `${p.risk} risk · ${p.initiator} · expires in ${Math.max(0, Math.round(p.expiresInMs / 1000))} s · decide in Guardian’s window`,
          to: 'approvals',
        }),
      ),
    ...i.alerts.map(
      (a, n): Decision => ({
        id: `alert-${n}`,
        tone: a.tone,
        title: a.text,
        detail: 'Guardian',
        ...(a.incident ? { to: 'incidents' as const, incident: a.incident } : { to: 'guardian' as const }),
      }),
    ),
    ...(i.heldTalks
      ? [
          {
            id: 'held',
            tone: 'error' as const,
            title: `${plural(i.heldTalks, 'agent conversation')} held for your review`,
            detail: 'Guardian stopped a message between agents',
            to: 'incidents' as const,
          },
        ]
      : []),
    ...(i.handoffs
      ? [
          {
            id: 'handoffs',
            tone: 'warning' as const,
            title: `${plural(i.handoffs, 'handoff')} waiting for your approval`,
            detail: 'Nothing is sent to the other agent until you approve it',
            to: 'handoffs' as const,
          },
        ]
      : []),
    ...(i.conflicts
      ? [
          {
            id: 'conflicts',
            tone: 'error' as const,
            title: `${plural(i.conflicts, 'file')} with merge conflicts`,
            detail: 'Resolve them before committing',
            to: 'review' as const,
          },
        ]
      : []),
  ];
}
