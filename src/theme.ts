/**
 * Spectra "Observatory" palette for the 3D scene and editor. Mirrors the CSS
 * tokens in styles.css. Participant identity colours (Claude Code
 * orange, Codex blue, human warm ivory) are separate from the semantic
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
  claude: '#FF8C00',
  codex: '#4C8DFF',
  human: '#F0E6D2',
  testing: '#789B83',
  guardian: '#B0B7BC',
  error: '#C9655B',
  /** What an open incident touched: brighter than a problem, on the dark map. */
  incident: '#FF6B60',
  warning: '#F4D35E',
  verified: '#6FAE7C',
} as const;

/** What an Agent Core is told apart by. A further agent needs an entry here and nothing else. */
export interface CoreIdentity {
  /** Its dark, its own colour, and the light near its white heart. */
  deep: string;
  body: string;
  edge: string;
  /** How its light leaves it, so that it is not told apart by colour alone: fine needles, curling wisps, or a still beacon. */
  light: 'needles' | 'wisps' | 'beacon';
}

export const identity = {
  // Hotter and redder than Radiant Amber around a white heart, so that it never reads as part of the silk.
  'claude-code': { deep: '#4A1500', body: '#FF6A0A', edge: '#FFC247', light: 'wisps' },
  codex: { deep: '#03184F', body: '#1470FF', edge: '#63D6FF', light: 'needles' },
  guardian: { deep: '#1B1F25', body: '#8C97AD', edge: '#E4ECFF', light: 'beacon' },
} as const satisfies Record<string, CoreIdentity>;

/** Shared measures of every core, in core radii unless a unit is named. */
export const core = {
  /** World size, kept between these sizes on screen. `farPx`: seen from well outside the map. */
  radius: 0.16,
  farPx: 6,
  minPx: 9.5,
  maxPx: 20,
  /** Guardian's: no larger than an agent, which is the news. */
  guardianPx: 9.5,
  /** What Guardian puts around itself or around an agent it holds. */
  ring: 1.5,
  ringThickness: 0.07,
  ringOpacity: 0.95,
  /** The light around the heart, and how far its rays reach. */
  glow: 0.8,
  rays: 1,
  /** Seconds. */
  pulse: 3.2,
  ripple: 0.9,
  trailSeconds: 1.9,
  trailPoints: 96,
  trailWidth: 1.5,
  trailOpacity: 1,
  /** Dust and the finest rays appear between these sizes on screen, in pixels. */
  detailPx: [6, 12],
  /** From here the agent's name is written out under its number. */
  closePx: 16,
} as const;
