import * as THREE from 'three';
import { LEVELS, type Level } from '../../guardian/center';
import { severity_rank } from '../../scene/risks';
import { pulse, security } from '../../theme';

/**
 * The Crimson Pulse, shared by a star's body and its halo. One vector for each star says everything: which severity it
 * comes from, which it goes to, and since when each. The rest is worked out on the graphics card from one clock, so
 * a pulse costs nothing for each file and each frame.
 */
export const riskVertex = /* glsl */ `
  attribute vec4 aRisk; // from, to, since when the second, since when the first; 0 is no risk
  uniform float uNow;
  uniform float uSteady; // 1: reduced motion or paused, one steady light at its peak
  uniform vec3 uRiskColor[5];
  uniform vec3 uRiskPulse[5]; // peak, seconds, least size on screen
  uniform float uRiskFloor;
  uniform float uRiskRise;
  uniform float uPixel; // world size of a pixel at a distance of 1
  varying vec3 vRisk;
  varying float vRisky;
  varying float vBeat;
  // It starts at its peak, sinks, and breathes; it is never less than the floor.
  float beat(int level, float t) {
    float wave = 0.5 + 0.5 * cos(6.2831853 * max(0.0, t - uRiskRise) / max(uRiskPulse[level].y, 0.1));
    return uRiskPulse[level].x * mix(mix(uRiskFloor, 1.0, wave), 1.0, uSteady);
  }
  // Returns the least radius of its glow, in world units, at this depth.
  float risk(float depth) {
    int a = int(aRisk.x + 0.5), b = int(aRisk.y + 0.5);
    vRisky = 0.0; vRisk = vec3(0.0); vBeat = 0.0;
    if (a == 0 && b == 0) return 0.0;
    float k = max(uSteady, smoothstep(0.0, uRiskRise, uNow - aRisk.z));
    vRisk = a == 0 ? uRiskColor[b] : b == 0 ? uRiskColor[a] : mix(uRiskColor[a], uRiskColor[b], k);
    vRisky = mix(float(a > 0), float(b > 0), k);
    vBeat = mix(a > 0 ? beat(a, uNow - aRisk.w) : 0.0, b > 0 ? beat(b, uNow - aRisk.z) : 0.0, k);
    return mix(uRiskPulse[a].z, uRiskPulse[b].z, k) * 0.5 * uPixel * depth;
  }
`;
export const riskFragment = /* glsl */ `
  varying vec3 vRisk;
  varying float vRisky;
  varying float vBeat;
`;

// The stars' shaders write their colours to the screen as they are, so these are not converted.
const screen_colour = (hex: string) => new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);

export const risk_uniforms = () => ({
  uNow: { value: 0 },
  uSteady: { value: 0 },
  uPixel: { value: 0.001 },
  uRiskFloor: { value: pulse.floor as number },
  uRiskRise: { value: pulse.rise as number },
  uRiskColor: { value: [new THREE.Color(0), ...LEVELS.map((l) => screen_colour(security[l].color))] },
  uRiskPulse: {
    value: [
      new THREE.Vector3(),
      ...LEVELS.map((l) => new THREE.Vector3(security[l].peak, security[l].seconds, security[l].beaconPx)),
    ],
  },
});

/** What each star shows, kept by path: a rescan gives stars new numbers, and must not start a pulse again. */
export class RiskLights {
  private at = new Map<string, [from: number, to: number, toSince: number, fromSince: number]>();

  /**
   * Take the marks of now and write them to `out`, four numbers for each star. A star whose severity is the same goes
   * on with its pulse; one that changed starts to change at `now`.
   */
  set(marks: readonly { path: string; node: number; worst: Level }[], now: number, out: Float32Array, node_of: (path: string) => number | undefined) {
    const next = new Map(marks.map((m) => [m.path, m]));
    for (const m of marks) {
      const was = this.at.get(m.path);
      const to = severity_rank(m.worst);
      if (was?.[1] === to) continue;
      this.at.set(m.path, [was?.[1] ?? 0, to, now, was?.[2] ?? now]);
    }
    for (const [path, was] of this.at) {
      if (next.has(path)) continue;
      if (was[1] > 0) this.at.set(path, [was[1], 0, now, was[2]]);
      // Long back to its own colour.
      else if (now - was[2] > pulse.rise) this.at.delete(path);
    }
    out.fill(0);
    for (const [path, v] of this.at) {
      const i = node_of(path);
      if (i !== undefined) out.set(v, i * 4);
    }
  }
}
