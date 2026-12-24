import { useFrame, useThree } from '@react-three/fiber';
import { useMemo } from 'react';
import * as THREE from 'three';
import type { Actor } from '../scene/activity';
import type { SceneModel } from '../scene/model';
import { comets } from '../state/agents';
import { palette } from '../theme';

/**
 * One moving light per real file event, flying from the actor's side of the
 * universe to the star the actor touched (Claude Code orange from the left,
 * Codex blue from the right, the user's own edits white from the viewer).
 * They are transient: the agent's sphere (AgentSpheres) and the star's glow are what persist.
 */
const FLIGHT = 1.25; // seconds
const FLARE = 0.7;
const TAIL = 11;
const MAX = 48;
const PER = TAIL + 2; // head + tail + flare
const COLORS: Record<Actor, THREE.Color> = {
  claude: new THREE.Color(palette.claude),
  codex: new THREE.Color(palette.codex),
  human: new THREE.Color(palette.human),
  system: new THREE.Color(palette.champagne),
};

const vertex = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying float vAlpha;
  varying vec3 vColor;
  uniform float uPixel;
  uniform float uMinPx;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // Perspective size, but never smaller than a legible minimum on screen.
    gl_PointSize = max(aSize * uPixel / max(0.5, -mv.z), aSize * uMinPx);
    vAlpha = aAlpha;
    vColor = aColor;
    gl_Position = projectionMatrix * mv;
    if (aAlpha <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;
const fragment = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float g = exp(-d * d * 4.0) * 0.8 + 0.9 * exp(-d * d * 22.0);
    gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.35 * exp(-d * d * 30.0)) * g * vAlpha, 1.0);
  }
`;

export function AgentActivity({ model }: { model: SceneModel }) {
  const { camera, size, gl } = useThree();
  const { geo, mat, pos, col, alpha, psize } = useMemo(() => {
    const n = MAX * PER;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const alpha = new Float32Array(n);
    const psize = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(psize, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uPixel: { value: 1 }, uMinPx: { value: 34 } },
    });
    return { geo, mat, pos, col, alpha, psize };
  }, []);

  const origin = useMemo(() => {
    const { center, radius } = model.frame;
    const [x, y, z] = center;
    return {
      claude: new THREE.Vector3(x - radius * 1.7, y + radius * 1.1, z + radius * 0.4),
      codex: new THREE.Vector3(x + radius * 1.7, y + radius * 1.1, z + radius * 0.4),
      system: new THREE.Vector3(x, y + radius * 1.8, z),
    };
  }, [model]);

  const a = useMemo(() => new THREE.Vector3(), []);
  const c = useMemo(() => new THREE.Vector3(), []);
  const b = useMemo(() => new THREE.Vector3(), []);
  const p = useMemo(() => new THREE.Vector3(), []);
  const launch = useMemo(() => new Map<(typeof comets)[number], THREE.Vector3>(), []);

  useFrame(() => {
    mat.uniforms.uPixel.value = size.height * gl.getPixelRatio() * 0.5;
    mat.uniforms.uMinPx.value = 34 * gl.getPixelRatio();
    const now = performance.now() / 1000;
    // Drop finished comets.
    for (let i = comets.length - 1; i >= 0; i--) {
      const target = model.byPath.get(comets[i].path);
      if (target !== undefined) comets[i].target = target;
      if (now - comets[i].at > FLIGHT + FLARE || target === undefined) {
        launch.delete(comets[i]);
        comets.splice(i, 1);
      }
    }
    alpha.fill(0);
    comets.slice(-MAX).forEach((k, slot) => {
      // The user's own edits come from where they are looking from.
      if (!launch.has(k)) launch.set(k, k.actor === 'human' ? camera.position.clone() : origin[k.actor].clone());
      a.copy(launch.get(k)!);
      b.fromArray(model.nodes[k.target].pos);
      c.copy(a).lerp(b, 0.5);
      c.y += a.distanceTo(b) * 0.25;
      const color = COLORS[k.actor];
      const t = (now - k.at) / FLIGHT;
      const base = slot * PER;
      for (let s = 0; s <= TAIL; s++) {
        const ts = t - s * 0.03;
        const i = base + s;
        if (ts < 0 || ts > 1) continue;
        const e = 1 - Math.pow(1 - ts, 2.2); // decelerate into the star
        const u = 1 - e;
        p.set(0, 0, 0)
          .addScaledVector(a, u * u)
          .addScaledVector(c, 2 * u * e)
          .addScaledVector(b, e * e);
        p.toArray(pos, i * 3);
        color.toArray(col, i * 3);
        alpha[i] = s === 0 ? 1 : 0.55 * Math.pow(1 - s / (TAIL + 1), 1.6);
        psize[i] = s === 0 ? 0.55 : 0.4 * (1 - s / (TAIL + 2));
      }
      // Arrival flare at the star.
      const f = (now - k.at - FLIGHT) / FLARE;
      if (f >= 0 && f <= 1) {
        const i = base + TAIL + 1;
        b.toArray(pos, i * 3);
        color.toArray(col, i * 3);
        alpha[i] = 0.9 * (1 - f);
        psize[i] = 0.6 + 1.6 * f;
      }
    });
    for (const name of ['position', 'aColor', 'aAlpha', 'aSize']) (geo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  });

  return <points geometry={geo} material={mat} frustumCulled={false} renderOrder={4} />;
}
