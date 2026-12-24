import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { pick_radius, node_radius, type SceneModel } from '../../scene/model';
import { useGuardianView, useShownWorkspace } from '../../state/lens';
import { useSpectra } from '../../state/store';
import { view_of } from '../../state/views';
import { core, identity } from '../../theme';
import { guardian_menu, open_guardian } from '../../ui/menus';
import { pointer_of } from './AgentMarkers';
import { CoreField } from './field';
import { GUARDIAN_LOOK } from './look';
import { MarkerTag, place_tag, pointer_actions, useCore } from './tags';

const KEY = 'guardian';
const CALM = new Set(['ready', 'monitoring']);

export function GuardianTag({ model }: { model: SceneModel }) {
  const view = useGuardianView();
  if (!view) return null;
  const root = model.nodes.findIndex((n) => n.kind === 'root');
  return (
    <div className="label-layer">
      <MarkerTag
        id={KEY}
        className={`core-tag--guardian is-${view.level}`}
        label={`Guardian, ${view.level}: ${view.text}`}
        facts={[
          ['Guardian', view.text],
          ['Click', view.incident ? 'opens the incident' : `opens ${view.section}`],
        ]}
        menu={() => guardian_menu(view.section, view.incident)}
        on_open={() => open_guardian(view.section, view.incident)}
        on_locate={() => useSpectra.getState().focus_node(Math.max(0, root))}
      >
        Guardian
        {!CALM.has(view.level) && <span className="core-tag__state"> · {view.level}</span>}
      </MarkerTag>
    </div>
  );
}

/**
 * Guardian beside the repository's root star: a platinum light, steadier than any agent's. It never travels and has no trail. What it shows is `guardian_view`: calm only when its report was read and has nothing to say.
 */
export function GuardianMarker({ model }: { model: SceneModel }) {
  const view = useGuardianView();
  const still = useSpectra((s) => s.prefs.reducedMotion || s.prefs.pauseAnimation);
  const front = view_of(useShownWorkspace()).id === 'guardian';
  const { gl, size } = useThree();
  const field = useMemo(() => new CoreField(1), []);
  useEffect(() => () => field.dispose(), [field]);
  const clock = useRef(0);
  const energy = useRef(0);
  const changed = useRef<{ level: string; since: number }>({ level: '', since: 0 });
  const root = useMemo(() => {
    const node = model.nodes.find((n) => n.kind === 'root') ?? model.nodes[0];
    return { at: new THREE.Vector3(...node.pos), reach: pick_radius(node_radius(node)) };
  }, [model]);
  const { at, axis } = useMemo(() => ({ at: new THREE.Vector3(), axis: new THREE.Vector3() }), []);

  useFrame(({ camera }, delta) => {
    const dt = Math.min(delta, 0.1);
    if (!still) clock.current += dt;
    if (!view) return field.commit(0);
    const look = GUARDIAN_LOOK[view.level];
    if (changed.current.level !== view.level) changed.current = { level: view.level, since: 0 };
    changed.current.since += dt;
    const cam = camera as THREE.PerspectiveCamera;
    const px = (2 * cam.position.distanceTo(root.at) * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
    const least = core.guardianPx + (front || look.energy >= 0.8 ? 1.5 : 0);
    const rpx = THREE.MathUtils.clamp((core.radius * 0.9) / px, least, core.maxPx);
    const r = rpx * px;
    // Below the root star and to its right as seen, clear of its label and of its click target.
    const away = Math.max(root.reach, 14 * px) + r * 2.1;
    at.copy(root.at)
      .addScaledVector(axis.setFromMatrixColumn(cam.matrixWorld, 0), away * 0.55)
      .addScaledVector(axis.setFromMatrixColumn(cam.matrixWorld, 1), away * -0.835);
    energy.current += (look.energy - energy.current) * (still ? 1 : 1 - Math.exp(-dt * 4));
    field.uniforms.uTime.value = clock.current * 0.4;
    field.uniforms.uLife.value = core.guardianLife;
    const { hovered, focused } = useCore.getState();
    field.put(
      0,
      {
        at,
        r,
        who: identity.guardian,
        look,
        energy: energy.current,
        // Brighter for a moment when an incident begins or ends; then only the steady signs stay.
        flash: still || CALM.has(view.level) ? 0 : Math.max(0, 1 - changed.current.since / core.flash),
        pulse: still || look.pulses === 'no' ? 0 : 0.5 + 0.5 * Math.sin((clock.current / core.pulse) * Math.PI),
        seed: 0.2,
      },
      cam.quaternion,
    );
    field.commit(1);
    axis.copy(at).project(cam);
    place_tag(
      KEY,
      {
        x: (axis.x * 0.5 + 0.5) * size.width,
        y: (-axis.y * 0.5 + 0.5) * size.height,
        r: rpx,
        seen: axis.z > -1 && axis.z < 1 && Math.abs(axis.x) < 1.03 && Math.abs(axis.y) < 1.03,
        far: false,
        must: !CALM.has(view.level) || hovered === KEY || focused === KEY,
        rank: -1,
      },
      size,
    );
  });

  useEffect(() => {
    const near = new THREE.Vector3();
    field.mesh.raycast = (ray, hits) => {
      if (!field.mesh.count) return;
      const cam = ray.camera as THREE.PerspectiveCamera;
      const px = (2 * cam.position.distanceTo(at) * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
      ray.ray.closestPointToPoint(at, near);
      if (near.distanceTo(at) <= Math.max(core.radius, (core.guardianPx + 5) * px) * 1.3)
        hits.push({ distance: 0.005, point: at.clone(), object: field.mesh, instanceId: 0 });
    };
  }, [field, at, size.height]);

  if (!view) return null;
  const act = pointer_actions(KEY, {
    open: () => open_guardian(view.section, view.incident),
    locate: () => useSpectra.getState().overview(),
    menu: () => guardian_menu(view.section, view.incident),
    label: 'Guardian',
  });
  const stop = (e: ThreeEvent<MouseEvent>, run: () => void) => {
    e.stopPropagation();
    run();
  };
  return (
    <primitive
      object={field.mesh}
      onClick={(e: ThreeEvent<MouseEvent>) => stop(e, act.on_click)}
      onDoubleClick={(e: ThreeEvent<MouseEvent>) => stop(e, act.on_double_click)}
      onContextMenu={(e: ThreeEvent<MouseEvent>) => stop(e, () => act.on_context_menu(pointer_of(e, gl.domElement)))}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => {
        stop(e, act.on_over);
        gl.domElement.style.cursor = 'pointer';
      }}
      onPointerOut={() => {
        act.on_out();
        gl.domElement.style.cursor = '';
      }}
    />
  );
}
