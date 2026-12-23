import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { bridge } from '../bridge';
import { pickRadius, starRadius, type SceneModel } from '../scene/model';
import { useCenter } from '../guardian/center';
import { describeLevel, level, useGuardian, type GuardianSnapshot } from '../state/guardian';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';

/** Guardian's silver, distinct from agents and the amber network. */
const SILVER = new THREE.Color('#B0B7BC');
const GRAPHITE = new THREE.Color('#2A2F35');
const RADIUS = 0.08;
/** Never smaller than this on screen, so Guardian can be found and clicked from any distance. */
const MIN_PX = 5;
/** The invisible click target, in sphere radii. */
const TARGET = 3;
const POLL_MS = 5000;

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const api = await import('@tauri-apps/api/core');
  return api.invoke<T>(command, args);
}

/** Read Guardian's real report for the open repository while the view is shown. */
function useGuardianReport() {
  const repoId = useSpectra((s) => s.repoId);
  const setReport = useGuardian((s) => s.set);
  useEffect(() => {
    if (!repoId || !bridge.canRunAgents) return;
    let live = true;
    const read = () =>
      Promise.all([
        invoke<GuardianSnapshot>('guardian_control', { repoId, action: 'status', epoch: 0, capacity: 1 }),
        // The global stop is not part of the worktree report.
        invoke<number | null>('agent_pause_state'),
      ])
        .then(([r, pause]) => live && setReport(repoId, { ...r, stopped: pause !== null }))
        .catch(() => live && setReport(repoId, null));
    void read();
    const t = window.setInterval(read, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(t);
      setReport(repoId, null);
    };
  }, [repoId, setReport]);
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
// Brushed metal without scene lights: graphite core, silver toward the rim, a
// soft top-left highlight. No bloom, no particles.
const fragment = /* glsl */ `
  uniform vec3 uSilver;
  uniform vec3 uGraphite;
  uniform float uGlow;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = clamp(dot(vNormal, vView), 0.0, 1.0);
    float rim = pow(1.0 - facing, 2.0);
    float spec = pow(clamp(dot(vNormal, normalize(vec3(-0.4, 0.6, 0.7))), 0.0, 1.0), 18.0);
    vec3 c = mix(uGraphite, uSilver, 0.45 + 0.55 * facing) + uSilver * rim * (0.35 + uGlow) + spec * 0.6;
    gl_FragColor = vec4(c, 1.0);
  }
`;
const haloFragment = /* glsl */ `
  uniform vec3 uSilver;
  uniform float uGlow;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = clamp(dot(vNormal, vView), 0.0, 1.0);
    gl_FragColor = vec4(uSilver * pow(facing, 3.0) * uGlow, 1.0);
  }
`;

/**
 * One small silver sphere beside the repository's root star. Steady when
 * Guardian has nothing to supervise, a restrained pulse while managed agent
 * runs are under its control, and a brief stronger emphasis when a quarantine
 * or stop needs attention. Clicking it opens the Guardian section.
 */
export function GuardianSphere({ model }: { model: SceneModel }) {
  useGuardianReport();
  const snapshot = useGuardian((s) => s.snapshot);
  const reduced = useSpectra((s) => s.prefs.reducedMotion || s.prefs.pauseAnimation);
  const { gl, size } = useThree();
  const group = useRef<THREE.Group>(null!);
  const state = snapshot ? level(snapshot) : null;
  const since = useRef(0);
  const last = useRef<string | null>(null);

  const root = useMemo(() => {
    const i = Math.max(
      0,
      model.nodes.findIndex((n) => n.kind === 'root'),
    );
    const node = model.nodes[i];
    return { at: new THREE.Vector3(...(node?.pos ?? [0, 0, 0])), reach: node ? pickRadius(starRadius(node)) : 0 };
  }, [model]);
  const axis = useMemo(() => new THREE.Vector3(), []);

  const { core, halo } = useMemo(() => {
    const uniforms = { uSilver: { value: SILVER }, uGraphite: { value: GRAPHITE }, uGlow: { value: 0 } };
    const core = new THREE.ShaderMaterial({ vertexShader: vertex, fragmentShader: fragment, uniforms });
    const halo = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: haloFragment,
      uniforms: { uSilver: { value: SILVER }, uGlow: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
    });
    return { core, halo };
  }, []);
  useEffect(
    () => () => {
      core.dispose();
      halo.dispose();
    },
    [core, halo],
  );

  useFrame(({ clock, camera }) => {
    if (!state || !group.current) return;
    const t = clock.elapsedTime;
    if (last.current !== state) {
      last.current = state;
      since.current = t;
    }
    // Emphasis fades over about six seconds after an incident appears; the
    // brighter steady level stays until it is resolved.
    const fresh = state === 'attention' ? Math.exp(-(t - since.current) / 2.5) : 0;
    const pulse = reduced ? 0 : state === 'monitoring' ? 0.5 + 0.5 * Math.sin(t * 1.6) : 0;
    const base = state === 'attention' ? 0.55 : state === 'monitoring' ? 0.25 : 0.12;
    const glow = base + 0.18 * pulse + (reduced ? 0 : 0.6 * fresh);
    core.uniforms.uGlow.value = glow;
    halo.uniforms.uGlow.value = glow;
    const cam = camera as THREE.PerspectiveCamera;
    const px =
      (2 * cam.position.distanceTo(root.at) * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) /
      size.height;
    const scale = Math.max(1, (MIN_PX * px) / RADIUS) * (1 + (reduced ? 0 : 0.35 * fresh));
    group.current.scale.setScalar(scale);
    // Beside the root star, below and to its right as seen, never at the centre. As the sphere grows
    // it moves out, so neither click target covers the other, and it stays under the star's label.
    const away = root.reach + RADIUS * TARGET * scale;
    group.current.position
      .copy(root.at)
      .addScaledVector(axis.setFromMatrixColumn(cam.matrixWorld, 0), away * 0.55)
      .addScaledVector(axis.setFromMatrixColumn(cam.matrixWorld, 1), away * -0.835);
  });

  if (!snapshot || !state) return null;
  const label = describeLevel(snapshot);
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    // Open Guardian's security center at its overview.
    useCenter.getState().go('Overview');
    useShell.getState().go('guardian');
  };
  return (
    <group ref={group}>
      <mesh material={core} renderOrder={4}>
        <sphereGeometry args={[RADIUS, 32, 16]} />
      </mesh>
      <mesh material={halo} renderOrder={4}>
        <sphereGeometry args={[RADIUS * 2.4, 24, 12]} />
      </mesh>
      {/* A larger invisible target so the small sphere is easy to click. */}
      <mesh
        onClick={onClick}
        onPointerOver={(e) => {
          e.stopPropagation();
          gl.domElement.style.cursor = 'pointer';
          gl.domElement.title = `${label}. Click to open Guardian.`;
        }}
        onPointerOut={() => {
          gl.domElement.style.cursor = '';
          gl.domElement.title = '';
        }}
      >
        <sphereGeometry args={[RADIUS * TARGET, 12, 8]} />
        <meshBasicMaterial colorWrite={false} depthWrite={false} transparent opacity={0} />
      </mesh>
    </group>
  );
}
