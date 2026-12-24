import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { node_emphasis, visible_set, zoom_expansion } from '../scene/detail';
import { with_folders } from '../scene/lens';
import { SceneModel, stable_number, pick_radius, node_radius } from '../scene/model';
import { build_links } from '../scene/silk';
import { useSpectra } from '../state/store';
import { palette } from '../theme';
import { useDrawn, useEmphasized, useMapFilter, usePinnedNodes, useRiskMarks } from '../state/lens';
import { RiskLights, risk_uniforms } from './shaders/risk';
import { haloFragment, haloVertex, starFragment, starVertex } from './shaders/star';
import { useContextMenu } from '../ui/ContextMenu';
import { node_menu } from '../ui/menus';
import { silkFragment, silkVertex } from './shaders/silk';

const TEX_WIDTH = 1024;

/**
 * Per-node animated state shared by stars and silk:
 *  reveal — 0..1 visibility (semantic zoom ignition / dissolution)
 *  heat   — 0..1 activity illumination (driven only by real events)
 *  emph   — 0..1 contextual prominence (focus trail, Focus mode), eased
 *  status — problem state per star (see scene/activity STATE)
 */
function useNodeState(model: SceneModel) {
  return useMemo(() => {
    const n = model.size;
    const rows = Math.max(1, Math.ceil(n / TEX_WIDTH));
    const data = new Float32Array(TEX_WIDTH * rows * 4);
    for (let i = 0; i < n; i++) data[i * 4 + 2] = 1; // full emphasis until context says otherwise
    const tex = new THREE.DataTexture(data, TEX_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.needsUpdate = true;
    return {
      reveal: new Float32Array(n),
      target: new Float32Array(n),
      heat: new Float32Array(n),
      emph: new Float32Array(n).fill(1),
      emphTarget: new Float32Array(n).fill(1),
      status: new Float32Array(n),
      /** Security: see shaders/risk. */
      risk: new Float32Array(n * 4),
      /** Stars whose heat/status are currently non-zero. */
      lit: new Set<number>(),
      data,
      tex,
    };
  }, [model]);
}

function node_geometry(count: number) {
  // Fewer facets for very large repositories; stars are small on screen.
  // Non-indexed icosphere vertex counts: detail 1 = 240, 2 = 960, 3 = 3840.
  return new THREE.IcosahedronGeometry(1, count > 1500 ? 1 : count > 400 ? 2 : 3);
}

export function SpatialScene({ model }: { model: SceneModel }) {
  const focus = useSpectra((s) => s.focus);
  const prefs = useSpectra((s) => s.prefs);
  const state = useNodeState(model);
  const { camera, size } = useThree();
  const far = Math.max(60, model.scene.stats.radius * 3.2);

  // ---------- Stars ----------
  const starMesh = useRef<THREE.InstancedMesh>(null!);
  const haloMesh = useRef<THREE.InstancedMesh>(null!);
  const pickMesh = useRef<THREE.InstancedMesh>(null!);

  const { starGeo, haloGeo, pickGeo, attrs } = useMemo(() => {
    const n = model.size;
    const radius = new Float32Array(n);
    const phase = new Float32Array(n);
    const period = new Float32Array(n);
    const tier = new Float32Array(n);
    model.nodes.forEach((node, i) => {
      radius[i] = node_radius(node);
      phase[i] = stable_number(node.id, 21) * Math.PI * 2;
      period[i] = 3 + 3 * stable_number(node.id, 22); // 3–6 s, naturally varied
      tier[i] = node.kind === 'file' ? 0 : node.kind === 'dir' ? 0.5 : 1;
    });
    const mk = (geo: THREE.BufferGeometry) => {
      geo.setAttribute('aRadius', new THREE.InstancedBufferAttribute(radius, 1));
      geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
      geo.setAttribute('aPeriod', new THREE.InstancedBufferAttribute(period, 1));
      geo.setAttribute('aTier', new THREE.InstancedBufferAttribute(tier, 1));
      const rev = new THREE.InstancedBufferAttribute(state.reveal, 1);
      rev.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aReveal', rev);
      const heat = new THREE.InstancedBufferAttribute(state.heat, 1);
      heat.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aHeat', heat);
      const risk = new THREE.InstancedBufferAttribute(state.risk, 4);
      risk.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aRisk', risk);
      for (const [name, arr] of [
        ['aEmphasis', state.emph],
        ['aState', state.status],
      ] as const) {
        const a = new THREE.InstancedBufferAttribute(arr, 1);
        a.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute(name, a);
      }
      return geo;
    };
    const starGeo = mk(node_geometry(n));
    const haloGeo = mk(new THREE.PlaneGeometry(1, 1));
    const pickGeo = new THREE.IcosahedronGeometry(1, 0);
    return { starGeo, haloGeo, pickGeo, attrs: { radius } };
  }, [model, state]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPulse: { value: 1 },
      uGlow: { value: 1 },
      uStarScale: { value: 1 },
      uAmber: { value: new THREE.Color(palette.brightAmber) },
      uWarning: { value: new THREE.Color(palette.warning) },
      uError: { value: new THREE.Color(palette.error) },
      uVerified: { value: new THREE.Color(palette.verified) },
      uFar: { value: far },
      ...risk_uniforms(),
    }),
    [far],
  );

  const starMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: starVertex,
        fragmentShader: starFragment,
        uniforms,
        transparent: true,
        depthWrite: true,
      }),
    [uniforms],
  );
  const haloMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: haloVertex,
        fragmentShader: haloFragment,
        uniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [uniforms],
  );

  // Instance transforms: translation only; radius lives in the shader.
  useEffect(() => {
    const m = new THREE.Matrix4();
    for (let i = 0; i < model.size; i++) {
      const [x, y, z] = model.nodes[i].pos;
      m.makeTranslation(x, y, z);
      starMesh.current.setMatrixAt(i, m);
      haloMesh.current.setMatrixAt(i, m);
    }
    starMesh.current.instanceMatrix.needsUpdate = true;
    haloMesh.current.instanceMatrix.needsUpdate = true;
    starMesh.current.computeBoundingSphere();
    haloMesh.current.computeBoundingSphere();
  }, [model]);

  // ---------- Silk ----------
  const silk = useMemo(() => {
    const b = build_links(model);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(b.position, 3));
    geo.setAttribute('aTangent', new THREE.BufferAttribute(b.tangent, 3));
    geo.setAttribute('aParams', new THREE.BufferAttribute(b.params, 4));
    geo.setAttribute('aEnds', new THREE.BufferAttribute(b.ends, 2));
    geo.setIndex(new THREE.BufferAttribute(b.index, 1));
    geo.computeBoundingSphere();
    const mat = new THREE.ShaderMaterial({
      vertexShader: silkVertex,
      fragmentShader: silkFragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: uniforms.uTime,
        uPulse: uniforms.uPulse,
        uGlow: uniforms.uGlow,
        uFar: uniforms.uFar,
        uAmbient: { value: 0.34 },
        uWidthScale: { value: 1 },
        uNodeTex: { value: state.tex },
        uTexWidth: { value: TEX_WIDTH },
        uCore: { value: new THREE.Color(palette.champagne) },
        uSilk: { value: new THREE.Color(palette.amberSilk) },
        uBronze: { value: new THREE.Color(palette.bronze) },
      },
    });
    return { geo, mat };
  }, [model, state, uniforms]);

  // ---------- Visibility: semantic zoom, mode, density, expansion, activity ----------
  const mode = useSpectra((s) => s.mode);
  const expanded = useSpectra((s) => s.expanded);
  const selected = useSpectra((s) => s.selected);
  const activity = useSpectra((s) => s.activity);
  const activityVersion = useSpectra((s) => s.activityVersion);
  const zoomOpen = useRef<Set<number>>(new Set());
  const activeKey = useRef('');
  const active = useRef<number[]>([]);
  // A star an agent rests beside, or that the open view rings, stays visible, however far out the view is.
  const marked = usePinnedNodes(model);
  const { only } = useMapFilter(model);
  const lit = useEmphasized(model);

  const apply_visibility = useCallback(() => {
    const vis = visible_set(model, {
      focus,
      mode,
      density: prefs.density,
      zoomOpen: zoomOpen.current,
      expanded,
      active: marked ? [...active.current, ...marked.split(',').map(Number)] : active.current,
      only: only && marked ? new Set([...only, ...with_folders(model, marked.split(',').map(Number))]) : only,
      selected,
    });
    const m = new THREE.Matrix4();
    // Risks move to the folder that is drawn: told only when what is drawn differs.
    const shown = useDrawn.getState();
    if (shown.model !== model || shown.drawn?.some((v, i) => v > 0 !== vis[i] > 0))
      useDrawn.setState({ model, drawn: Float32Array.from(vis) });
    for (let i = 0; i < model.size; i++) {
      state.target[i] = vis[i];
      // Pick targets only for visible stars.
      const [x, y, z] = model.nodes[i].pos;
      const r = vis[i] ? pick_radius(attrs.radius[i]) : 0;
      m.makeScale(r, r, r).setPosition(x, y, z);
      pickMesh.current.setMatrixAt(i, m);
    }
    pickMesh.current.instanceMatrix.needsUpdate = true;
    pickMesh.current.computeBoundingSphere();
  }, [model, focus, selected, mode, prefs.density, expanded, marked, only, state, attrs]);

  useEffect(() => {
    zoomOpen.current = new Set();
  }, [model]);
  useEffect(apply_visibility, [apply_visibility]);

  useEffect(() => {
    const e = node_emphasis(model, { focus, selected, mode, lit });
    state.emphTarget.set(e);
  }, [model, focus, selected, mode, lit, state]);

  // ---------- Security risks ----------
  const lights = useMemo(() => new RiskLights(), []);
  const risks = useRiskMarks(model);
  const now = useRef(0);
  useEffect(() => {
    const marks = risks.map((m) => ({ node: m.node, worst: m.worst, path: model.nodes[m.node].path }));
    lights.set(marks, now.current, state.risk, (path) => model.byPath.get(path));
    for (const g of [starGeo, haloGeo]) (g.getAttribute('aRisk') as THREE.BufferAttribute).needsUpdate = true;
  }, [lights, risks, model, state, starGeo, haloGeo]);

  // A new event may light a star that is not shown yet.
  useEffect(() => {
    refresh_activity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityVersion]);

  /** Re-sample activity; returns whether any star's heat or state changed. */
  const refresh_activity = () => {
    const now = performance.now() / 1000;
    const ids = activity.active(now);
    const key = ids.join(',');
    let dirty = false;
    for (const i of state.lit) {
      if (!ids.includes(i)) {
        state.heat[i] = 0;
        state.status[i] = 0;
        state.data[i * 4 + 1] = 0;
        state.lit.delete(i);
        dirty = true;
      }
    }
    for (const i of ids) {
      if (i >= model.size) continue;
      state.heat[i] = activity.heat(i, now);
      state.status[i] = activity.state(i, now);
      state.data[i * 4 + 1] = state.heat[i];
      state.lit.add(i);
      dirty = true;
    }
    if (key !== activeKey.current) {
      activeKey.current = key;
      active.current = ids;
      apply_visibility();
    }
    if (dirty) {
      for (const g of [starGeo, haloGeo]) {
        (g.getAttribute('aHeat') as THREE.BufferAttribute).needsUpdate = true;
        (g.getAttribute('aState') as THREE.BufferAttribute).needsUpdate = true;
      }
      state.tex.needsUpdate = true;
    }
  };

  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.far = far * 4;
    cam.near = 0.05;
    cam.updateProjectionMatrix();
  }, [camera, far]);

  // ---------- Frame loop ----------
  const clock = useRef(0);
  const tick = useRef(0);
  useFrame((_, dt) => {
    const animate = !prefs.pauseAnimation && !prefs.reducedMotion;
    if (animate) clock.current += Math.min(dt, 0.1);
    uniforms.uTime.value = clock.current;
    uniforms.uPulse.value = prefs.reducedMotion ? 0 : 1;
    uniforms.uGlow.value = prefs.glow * (prefs.highContrast ? 1.25 : 1);
    uniforms.uStarScale.value = prefs.starScale;
    // Its own clock: a change of severity still passes while the pulse is held steady.
    now.current += Math.min(dt, 0.1);
    uniforms.uNow.value = now.current;
    uniforms.uSteady.value = animate ? 0 : 1;
    const { fov } = camera as THREE.PerspectiveCamera;
    uniforms.uPixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2)) / size.height;

    // Semantic zoom by camera distance, a few times a second; hysteresis in zoom_expansion.
    tick.current += dt;
    if (tick.current > 0.2) {
      tick.current = 0;
      if (mode !== 'universe' && mode !== 'detail') {
        const p = camera.position;
        const next = zoom_expansion(model, [p.x, p.y, p.z], zoomOpen.current, state.target);
        const prev = zoomOpen.current;
        if (next.size !== prev.size || [...next].some((i) => !prev.has(i))) {
          zoomOpen.current = next;
          apply_visibility();
        }
      }
      if (state.lit.size > 0) refresh_activity();
    }

    const rate = prefs.reducedMotion ? 1 : 1 - Math.exp(-dt * 3.2);
    let revealed = false;
    let emphasized = false;
    const { reveal, target, emph, emphTarget, data } = state;
    for (let i = 0; i < reveal.length; i++) {
      const d = target[i] - reveal[i];
      if (d !== 0) {
        reveal[i] = Math.abs(d) < 0.004 ? target[i] : reveal[i] + d * rate;
        data[i * 4] = reveal[i];
        revealed = true;
      }
      const e = emphTarget[i] - emph[i];
      if (e !== 0) {
        emph[i] = Math.abs(e) < 0.004 ? emphTarget[i] : emph[i] + e * rate;
        data[i * 4 + 2] = emph[i];
        emphasized = true;
      }
    }
    for (const [flag, name] of [
      [revealed, 'aReveal'],
      [emphasized, 'aEmphasis'],
    ] as const) {
      if (!flag) continue;
      (starGeo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
      (haloGeo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    }
    if (revealed || emphasized) state.tex.needsUpdate = true;
  });

  // ---------- Interaction ----------
  const hover = useSpectra((s) => s.hover);
  const focus_node = useSpectra((s) => s.focus_node);
  const on_move = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (e.instanceId !== undefined) hover(e.instanceId);
  };
  const on_click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.instanceId === undefined) return;
    focus_node(e.instanceId);
  };
  // Right-click a star: its file or folder menu (it is selected, not flown to).
  const on_context_menu = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    e.nativeEvent.preventDefault();
    if (e.instanceId === undefined) return;
    const index = e.instanceId;
    useSpectra.getState().select(index);
    const n = model.nodes[index];
    useContextMenu.getState().open(e.nativeEvent.clientX, e.nativeEvent.clientY, n.path || n.name, node_menu(index));
  };

  return (
    <group>
      <mesh geometry={silk.geo} material={silk.mat} frustumCulled={false} renderOrder={1} />
      <instancedMesh ref={haloMesh} args={[haloGeo, haloMat, model.size]} frustumCulled={false} renderOrder={2} />
      <instancedMesh ref={starMesh} args={[starGeo, starMat, model.size]} renderOrder={3} />
      <instancedMesh
        ref={pickMesh}
        args={[pickGeo, undefined, model.size]}
        onPointerMove={on_move}
        onPointerOut={() => hover(null)}
        onClick={on_click}
        onContextMenu={on_context_menu}
      >
        <meshBasicMaterial colorWrite={false} depthWrite={false} transparent opacity={0} />
      </instancedMesh>
    </group>
  );
}
