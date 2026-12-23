/** A request shown in Guardian's authorization window (built natively in authorization.rs). */
export interface Ask {
  title: string;
  summary: string;
  initiator: string;
  action: string;
  why: string;
  resources: string[];
  risk: 'moderate' | 'high' | 'critical';
  execution: string;
  privileges: string;
  approve: string;
  deny: string;
  policy: string;
  quote: string | null;
  /** What "Approve for this session" covers; null when Guardian's policy asks every time. */
  session: string | null;
  technical: [string, string][];
}

/** Risk is shown as a word and a glyph, never by colour alone. */
export const RISK: Record<Ask['risk'], { label: string; glyph: string }> = {
  moderate: { label: 'Moderate risk', glyph: '◆' },
  high: { label: 'High risk', glyph: '▲' },
  critical: { label: 'Critical risk', glyph: '⬢' },
};

/** m:ss for the time left; never negative. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
