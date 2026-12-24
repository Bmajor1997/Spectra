import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { create } from 'zustand';
import { AGENT_NAME } from '../agents/conversation';
import { GROUP_PAST } from '../agents/grouping';
import { marks, stateText, type Mark, type Presence, type SessionState } from '../agents/presence';
import { drawnAt, joinedFolders } from '../scene/lens';
import type { SceneModel } from '../scene/model';
import { starRadius } from '../scene/model';
import { useAgents } from '../state/agents';
import { usePresences } from '../state/lens';
import { useSpectra } from '../state/store';
import { palette } from '../theme';
import { taken } from './Labels';

const COLOR = { 'claude-code': palette.claude, codex: palette.codex } as const;
/** World size, kept between these sizes on screen so an agent is found at any distance. */
const RADIUS = 0.12;
const MIN_PX = 6.5;
const MAX_PX = 14;

/** Folders whose agents share a sphere, because from here they are too close together to tell apart. */
const useJoined = create<{ model: SceneModel | null; folders: ReadonlySet<number> }>(() => ({
  model: null,
  folders: new Set(),
}));

/** The spheres to draw. Past six agents, those close together on screen share one, until the view comes nearer. */
function useMarks(model: SceneModel): { all: Presence[]; list: Mark[] } {
  const all = usePresences(model);
  const joined = useJoined((s) => (s.model === model ? s.folders : null));
  return useMemo(
    () => ({ all, list: marks(all, joined ? (n) => drawnAt(model, joined, n) : undefined) }),
    [all, joined, model],
  );
}

/** Where each session's sphere is drawn now, for the lines between them (see AgentTrails). */
export const spots = new Map<string, THREE.Vector3>();

const tags = new Map<string, HTMLElement>();

/** Names beside the spheres, in the DOM layer over the canvas. The agent console says the same in text. */
export function AgentTags({ model }: { model: SceneModel }) {
  const { list } = useMarks(model);
  return (
    <div className="label-layer" aria-hidden="true">
      {list.map((p) => (
        <div
          key={p.key}
          className={`agent-tag agent-tag--${p.agent} is-${p.state}`}
          ref={(el) => {
            if (el) tags.set(p.key, el);
            else tags.delete(p.key);
          }}
        >
          {p.id}
          {p.others.length > 0 && ` +${p.others.length}`}
          {p.state !== 'working' && ` · ${stateText(p)}`}
        </div>
      ))}
    </div>
  );
}

const vertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
// The state is a shape and not a shade. Working: a lit solid sphere. Idle: only its rim. Stopped: the rim
// around a square, as on a stop button. Quarantined: the rim broken into dashes, held where it was.
const SHAPE: Record<SessionState, number> = { idle: 0, working: 1, stopped: 2, quarantined: 3 };
const fragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uShape;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = clamp(dot(vNormal, vView), 0.0, 1.0);
    float rim = smoothstep(0.72, 0.5, facing);
    // Across the disc as it is seen, so that a shape stays centred away from the middle of the view.
    vec2 disc = (vNormal - dot(vNormal, vView) * vView).xy;
    vec3 color = uColor * 0.8;
    float alpha = rim;
    if (uShape > 2.5) {
      float turn = atan(disc.y, disc.x) / 6.2831853;
      alpha = smoothstep(0.86, 0.7, facing) * step(0.42, fract(turn * 7.0));
      color = uColor;
    } else if (uShape > 1.5) {
      alpha = max(rim, step(max(abs(disc.x), abs(disc.y)), 0.34));
      color = uColor;
    } else if (uShape > 0.5) {
      float spec = pow(clamp(dot(vNormal, normalize(vec3(-0.4, 0.6, 0.7))), 0.0, 1.0), 14.0);
      color = uColor * (0.45 + 0.65 * facing) + vec3(spec * 0.55);
      alpha = 1.0;
    }
    gl_FragColor = vec4(color, alpha);
    if (gl_FragColor.a < 0.02) discard;
    #include <colorspace_fragment>
  }
`;

/** Past six agents, a name that would cover another agent's is left out: earlier ones (working first) keep theirs. */
const tagRects = new Map<string, { rank: number; box: [number, number, number, number] }>();
function crowded(key: string, rank: number, [l, t, r, b]: [number, number, number, number]): boolean {
  for (const [other, { rank: before, box }] of tagRects)
    if (other !== key && before < rank && l < box[2] && r > box[0] && t < box[3] && b > box[1]) return true;
  return false;
}

function Sphere({
  presence,
  model,
  order,
  rank,
  many,
}: {
  presence: Mark;
  model: SceneModel;
  order: number;
  /** Its place in the list of agents, working ones first. */
  rank: number;
  many: boolean;
}) {
  const { size, gl } = useThree();
  const still = useSpectra((s) => s.prefs.reducedMotion || s.prefs.pauseAnimation);
  const mesh = useRef<THREE.Mesh>(null!);
  /** Where the sphere is on its way to the star it was last seen at; null before the first frame. */
  const at = useRef<THREE.Vector3 | null>(null);
  const { goal, right, up, shown } = useMemo(
    () => ({
      goal: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      shown: new THREE.Vector3(),
    }),
    [],
  );
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        uniforms: { uColor: { value: new THREE.Color(COLOR[presence.agent]) }, uShape: { value: 1 } },
      }),
    [presence.agent],
  );
  useEffect(() => () => material.dispose(), [material]);
  useEffect(
    () => () => {
      taken.delete(presence.key);
      tagRects.delete(presence.key);
    },
    [presence.key],
  );
  const keys = useMemo(() => [presence.key, ...presence.others.map((o) => o.key)], [presence]);
  useEffect(() => () => keys.forEach((k) => spots.delete(k)), [keys]);

  useFrame(({ camera }, dt) => {
    const node = model.nodes[presence.node];
    if (!node || !mesh.current) return;
    goal.fromArray(node.pos);
    if (!at.current) at.current = goal.clone();
    // Glide to the next file; with reduced motion, simply be there.
    else at.current.lerp(goal, still ? 1 : 1 - Math.exp(-dt * 3.5));

    const cam = camera as THREE.PerspectiveCamera;
    const distance = Math.max(0.1, cam.position.distanceTo(at.current));
    const px = (2 * distance * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
    // A held or stopped session needs room for its shape.
    const least = presence.state === 'quarantined' || presence.state === 'stopped' ? 9 : MIN_PX;
    const r = THREE.MathUtils.clamp(RADIUS, least * px, MAX_PX * px);
    // Beside the star, never over it: up and to the right, each further agent one step higher.
    const gap = starRadius(node) + r * 1.6;
    right.setFromMatrixColumn(cam.matrixWorld, 0);
    up.setFromMatrixColumn(cam.matrixWorld, 1);
    shown
      .copy(at.current)
      .addScaledVector(right, gap)
      // Clear of the file's own label, which sits level with the star.
      .addScaledVector(up, gap + 9 * px + order * r * 2.6);
    mesh.current.position.copy(shown);
    mesh.current.scale.setScalar(r);
    for (const key of keys) {
      const spot = spots.get(key);
      if (spot) spot.copy(shown);
      else spots.set(key, shown.clone());
    }
    material.uniforms.uShape.value = SHAPE[presence.state];

    const tag = tags.get(presence.key);
    if (!tag) return;
    goal.copy(shown).project(cam);
    const x = (goal.x * 0.5 + 0.5) * size.width + r / px + 4;
    const y = (-goal.y * 0.5 + 0.5) * size.height - 8;
    const end = x + (tag.offsetWidth || 60);
    const visible = goal.z > -1 && goal.z < 1 && Math.abs(goal.x) < 1.05 && Math.abs(goal.y) < 1.05;
    const named = visible && !(many && crowded(presence.key, rank, [x, y, end, y + 16]));
    if (named) tagRects.set(presence.key, { rank, box: [x, y, end, y + 16] });
    else tagRects.delete(presence.key);
    tag.style.opacity = named ? '' : '0';
    tag.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    // The sphere itself still needs its room when its name is left out.
    if (visible) taken.set(presence.key, [x - (2 * r) / px - 4, y, named ? end : x, y + 16]);
    else taken.delete(presence.key);
  });

  return (
    <mesh
      ref={mesh}
      material={material}
      renderOrder={5}
      onClick={(e) => {
        e.stopPropagation();
        useAgents.getState().openSession(presence.agent, presence.slot);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        gl.domElement.style.cursor = 'pointer';
        gl.domElement.title = `${presence.id} · ${AGENT_NAME[presence.agent]} · ${stateText(presence)}, last seen at ${model.nodes[presence.node]?.path || model.scene.repo.name}.${presence.others.length ? ` Also here: ${presence.others.map((o) => `${o.id} (${stateText(o)})`).join(', ')}.` : ''} Click to open the session.`;
      }}
      onPointerOut={() => {
        gl.domElement.style.cursor = '';
        gl.domElement.title = '';
      }}
    >
      <sphereGeometry args={[1, 24, 16]} />
    </mesh>
  );
}

/**
 * One lasting sphere per agent session, resting beside the file it was last
 * observed at. Comets still mark each action; the sphere is where the agent is
 * between them. Its shape says whether it works, rests, is stopped or is quarantined.
 */
export function AgentSpheres({ model }: { model: SceneModel }) {
  const { all, list } = useMarks(model);
  const { size } = useThree();
  const since = useRef(1);
  useFrame(({ camera }, dt) => {
    since.current += dt;
    if (since.current < 0.25) return;
    since.current = 0;
    const was = useJoined.getState();
    const before = was.model === model ? was.folders : new Set<number>();
    const cam = camera as THREE.PerspectiveCamera;
    const scale = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
    const folders =
      all.length > GROUP_PAST
        ? joinedFolders(
            model,
            all.map((p) => p.node),
            (i) =>
              Math.max(0.1, Math.hypot(...model.nodes[i].pos.map((v, k) => v - cam.position.getComponent(k)))) * scale,
            before,
          )
        : new Set<number>();
    if (was.model !== model || folders.size !== before.size || [...folders].some((f) => !before.has(f)))
      useJoined.setState({ model, folders });
  });
  const seen = new Map<number, number>();
  return (
    <>
      {list.map((p, rank) => {
        const order = seen.get(p.node) ?? 0;
        seen.set(p.node, order + 1);
        return (
          <Sphere key={p.key} presence={p} model={model} order={order} rank={rank} many={all.length > GROUP_PAST} />
        );
      })}
    </>
  );
}
