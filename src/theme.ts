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
  /** The colour of its light, and the light next to its white heart. */
  body: string;
  hot: string;
}

export const identity = {
  // Solar Ember: hotter and deeper than Radiant Amber, and well away from the reds of security.
  'claude-code': { body: '#FF6206', hot: '#FFC27A' },
  // Electric Sapphire.
  codex: { body: '#0F4CFF', hot: '#7CC0FF' },
  // Platinum.
  guardian: { body: '#A9B4C6', hot: '#EEF3FF' },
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
  glow: 0.9,
  /** How much its light wavers, 0 to 1. Guardian's hardly does. */
  life: 0.5,
  guardianLife: 0.08,
  /** Seconds. */
  pulse: 3.2,
  flash: 0.9,
  trailSeconds: 1.7,
  trailPoints: 96,
  trailWidth: 1.15,
  trailOpacity: 1,
  /** From here the agent's name is written out under its number. */
  closePx: 16,
} as const;

/**
 * The Crimson Pulse: how a file with an open security risk lights up (render/shaders/star). All red, and only here.
 * `peak`: its light at the height of a pulse, where 1 is as bright as an agent. `seconds`: from one pulse to the next.
 * `beaconPx`: how wide its glow is at least on screen, however far away and small the file is.
 */
export const security = {
  low: { color: '#941818', peak: 0.3, seconds: 6, beaconPx: 30 },
  moderate: { color: '#D51C1C', peak: 0.5, seconds: 5, beaconPx: 36 },
  high: { color: '#FF3030', peak: 0.75, seconds: 4, beaconPx: 44 },
  critical: { color: '#FF0000', peak: 1, seconds: 3, beaconPx: 54 },
} as const;
export const pulse = {
  /** The least light between two pulses, as a share of the peak. */
  floor: 0.4,
  /** Seconds a change takes: from amber to red, from one severity to another, and back. */
  rise: 1.4,
  /** On-screen distance under which beacons are one, and over which they part again. */
  joinPx: { near: 30, far: 42 },
  /** A file at least this large on screen, in pixels, has its name and the whole label. */
  nearPx: 4.5,
  /** Labels on the map at once. The overview has all of them. */
  labels: 40,
} as const;
