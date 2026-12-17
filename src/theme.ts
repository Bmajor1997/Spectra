/**
 * Spectra palette. Agent colours are prototype references; verify official
 * brand colours and usage requirements before production distribution.
 */
export const palette = {
  obsidian: '#080A0E',
  surface: '#101216',
  bronze: '#64401E',
  amberSilk: '#BA854B',
  champagne: '#E4B67C',
  brightAmber: '#FFB54A',
  star: '#FFFFFF',
  claude: '#D97757',
  codex: '#478BFF',
  error: '#EF4444',
  warning: '#EAB308',
  verified: '#22C55E',
} as const;

export type AgentKind = 'claude-code' | 'codex';

export const agentColor: Record<AgentKind, string> = {
  'claude-code': palette.claude,
  codex: palette.codex,
};

export const agentLabel: Record<AgentKind, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
};
