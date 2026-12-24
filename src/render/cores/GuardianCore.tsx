import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { pickRadius, starRadius, type SceneModel } from '../../scene/model';
import { useGuardianView } from '../../state/lens';
import { useShell } from '../../state/shell';
import { useSpectra } from '../../state/store';
import { viewOf } from '../../state/views';
import { core, identity } from '../../theme';
import { guardianMenu, openGuardian } from '../../ui/menus';
import { pointerOf } from './AgentCores';
import { CoreField } from './field';
import { GUARDIAN_LOOK, RING, detail } from './look';
import { CoreTag, place, pointerActions, useCore } from './tags';

const KEY = 'guardian';
const UP = { x: 0, y: 1 };
const CALM = new Set(['ready', 'monitoring']);

export function GuardianTag({ model }: { model: SceneModel }) {
  const view = useGuardianView();
  if (!view) return null;
  const root = model.nodes.findIndex((n) => n.kind === 'root');
  return (
    <div className="label-layer">
      <CoreTag
        id={KEY}
        className={`core-tag--guardian is-${view.level}`}
        label={`Guardian, ${view.level}: ${view.text}`}
        facts={[
          ['Guardian', view.text],
          ['Click', `opens ${view.section}`],
        ]}
        menu={() => guardianMenu(view.section)}
        onOpen={() => openGuardian(view.section)}
        onLocate={() => useSpectra.getState().focusNode(Math.max(0, root))}
      >
        GUARDIAN
        {!CALM.has(view.level) && <span className="core-tag__state"> · {view.level}</span>}
      </CoreTag>
    </div>
  );
}

/**
 * Guardian beside the repository's root star: clear glass with a honeycomb in it, a band of light and a few
 * separate marks that do not turn. It never travels. What it shows is `guardianView`: calm only when its report was read and has nothing to say.
 */
export function GuardianCore({ model }: { model: SceneModel }) {
  const view = useGuardianView();
  const still = useSpectra((s) => s.prefs.reducedMotion || s.prefs.pauseAnimation);
  const contrast = useSpectra((s) => s.prefs.highContrast);
  const front = useShell((s) => viewOf(s.workspace).id === 'guardian');
  const { gl, size } = useThree();
  const field = useMemo(() => new CoreField(1), []);
  useEffect(() => () => field.dispose(), [field]);
  const clock = useRef(0);
  const energy = useRef(0);
  const changed = useRef<{ level: string; since: number }>({ level: '', since: 0 });
  const root = useMemo(() => {
    const node = model.nodes.find((n) => n.kind === 'root') ?? model.nodes[0];
    return { at: new THREE.Vector3(...node.pos), reach: pickRadius(starRadius(node)) };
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
    const least = core.guardianPx + (front || look.ring === RING.alert || look.ring === RING.alarm ? 2 : 0);
    const rpx = THREE.MathUtils.clamp((core.radius * 0.85) / px, least, core.maxPx);
    const r = rpx * px;
    // Below the root star and to its right as seen, clear of its label and of its click target.
    const away = Math.max(root.reach, 14 * px) + r * core.ring;
    at.copy(root.at)
      .addScaledVector(axis.setFromMatrixColumn(cam.matrixWorld, 0), away * 0.55)
      .addScaledVector(axis.setFromMatrixColumn(cam.matrixWorld, 1), away * -0.835);
    energy.current += (look.energy - energy.current) * (still ? 1 : 1 - Math.exp(-dt * 4));
    field.uniforms.uTime.value = clock.current * 0.4;
    field.uniforms.uContrast.value = contrast ? 1.6 : 1;
    const { hovered, focused } = useCore.getState();
    field.put(
      0,
      {
        at,
        r,
        who: identity.guardian,
        look,
        energy: energy.current,
        turn: 0,
        detail: detail(rpx, core.detailPx),
        // One ring leaves when an incident begins or ends; then only the steady signs stay.
        ripple:
          still || CALM.has(view.level) || changed.current.since > core.ripple
            ? 0
            : changed.current.since / core.ripple,
        pulse: still || look.pulses === 'no' ? 0 : 0.5 + 0.5 * Math.sin((clock.current / core.pulse) * Math.PI),
        seed: 0.2,
        focus: focused === KEY,
        wind: UP,
      },
      cam.quaternion,
    );
    field.commit(1);
    axis.copy(at).project(cam);
    place(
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
      if (near.distanceTo(at) <= Math.max(core.radius, (core.guardianPx + 4) * px) * core.shell)
        hits.push({ distance: 0.005, point: at.clone(), object: field.mesh, instanceId: 0 });
    };
  }, [field, at, size.height]);

  if (!view) return null;
  const act = pointerActions(KEY, {
    open: () => openGuardian(view.section),
    locate: () => useSpectra.getState().overview(),
    menu: () => guardianMenu(view.section),
    label: 'Guardian',
  });
  const stop = (e: ThreeEvent<MouseEvent>, run: () => void) => {
    e.stopPropagation();
    run();
  };
  return (
    <primitive
      object={field.mesh}
      onClick={(e: ThreeEvent<MouseEvent>) => stop(e, act.onClick)}
      onDoubleClick={(e: ThreeEvent<MouseEvent>) => stop(e, act.onDoubleClick)}
      onContextMenu={(e: ThreeEvent<MouseEvent>) => stop(e, () => act.onContextMenu(pointerOf(e, gl.domElement)))}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => {
        stop(e, act.onOver);
        gl.domElement.style.cursor = 'pointer';
      }}
      onPointerOut={() => {
        act.onOut();
        gl.domElement.style.cursor = '';
      }}
    />
  );
}
