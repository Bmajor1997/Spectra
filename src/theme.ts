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
  warning: '#F4D35E',
  verified: '#6FAE7C',
} as const;

/** What an Agent Core is told apart by. A further agent needs an entry here and nothing else. */
export interface CoreIdentity {
  /** The dark between its currents, its own colour, and the hot light of its edge. */
  deep: string;
  body: string;
  edge: string;
  /** Burning energy for those that work, still glass for the one that watches. */
  matter: 'plasma' | 'glass';
}

export const identity = {
  // Fire: far hotter and redder at its heart than Radiant Amber, so that it never reads as part of the silk.
  'claude-code': { deep: '#4A0E00', body: '#FF5A08', edge: '#FFC247', matter: 'plasma' },
  codex: { deep: '#03124F', body: '#0F5BFF', edge: '#5FDCFF', matter: 'plasma' },
  guardian: { deep: '#15181C', body: '#8F9AA6', edge: '#F2F7FF', matter: 'glass' },
} as const satisfies Record<string, CoreIdentity>;

/** Shared measures of every core, in core radii unless a unit is named. */
export const core = {
  /** World size, kept between these sizes on screen. `farPx`: seen from well outside the map. */
  radius: 0.16,
  farPx: 5,
  minPx: 8.5,
  maxPx: 20,
  /** Guardian's, no larger than an agent at work: it watches, the agents are the news. */
  guardianPx: 7.5,
  shell: 1.06,
  shellThickness: 0.045,
  shellOpacity: 1,
  /** The arcs around an agent and Guardian's band, and what Guardian puts around either. */
  orbit: 1.62,
  orbitThickness: 0.035,
  ring: 1.5,
  ringThickness: 0.06,
  ringOpacity: 0.9,
  /** Flames at full energy, and the light around the core. */
  flame: 0.85,
  glow: 0.5,
  /** Turns of the energy arcs in a second, at full activity. */
  spin: 0.07,
  /** Seconds. */
  pulse: 3.2,
  ripple: 0.9,
  trailSeconds: 1.7,
  trailPoints: 72,
  trailWidth: 1.9,
  trailOpacity: 0.95,
  /** A plain bright orb up to the first of these sizes on screen, in pixels; from the second on, flames, currents and glass. */
  detailPx: [10, 17],
  /** From here the agent's name is written out under its number. */
  closePx: 16,
} as const;
