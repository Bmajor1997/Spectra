/**
 * Spectra "Observatory" palette for the 3D scene and editor. Mirrors the CSS
 * tokens in styles.css. Participant identity colours (Claude Code muted
 * copper, Codex steel blue, human warm ivory) are separate from the semantic
 * status colours. The stars and Radiant Amber Silk keep their approved look.
 */
export const palette = {
  obsidian: '#101214',
  surface: '#17191C',
  bronze: '#64401E',
  amberSilk: '#BA854B',
  champagne: '#E4B67C',
  brightAmber: '#FFB54A',
  star: '#FFFFFF',
  claude: '#CE9560',
  codex: '#7296B8',
  human: '#F0E6D2',
  testing: '#789B83',
  guardian: '#B0B7BC',
  error: '#C9655B',
  warning: '#D2A04F',
  verified: '#6FAE7C',
} as const;
