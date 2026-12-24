import type React from 'react';
import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
type OrbitControlsImpl = React.ComponentRef<typeof OrbitControls>;
import type { SceneModel } from '../scene/model';
import { field_of_view, parse_pose } from './framing';
import { useSpectra } from '../state/store';

interface Flight {
  fromPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toPos: THREE.Vector3;
  toTarget: THREE.Vector3;
  t: number;
  duration: number;
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function camera_key(model: SceneModel) {
  return `spectra.camera.v1:${model.scene.repo.root}`;
}

/**
 * Free orbit / pan / dolly via OrbitControls, plus smooth fly-to transitions
 * for semantic zoom. Never resets the camera abruptly: every request becomes
 * an eased flight from the current viewpoint (instant under reduced motion).
 * The camera pose is persisted per repository.
 */
export function CameraRig({ model }: { model: SceneModel }) {
  const controls = useRef<OrbitControlsImpl>(null!);
  const { camera, size } = useThree();
  // A panel beside the map narrows it: keep what was in view across.
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.fov = field_of_view(size.width, size.height);
    cam.updateProjectionMatrix();
  }, [camera, size.width, size.height]);
  const request = useSpectra((s) => s.camera);
  const reducedMotion = useSpectra((s) => s.prefs.reducedMotion);
  const flight = useRef<Flight | null>(null);
  const radius = Math.max(8, model.scene.stats.radius);

  const overview_pose = () => {
    const dir = new THREE.Vector3(0.38, 0.42, 1).normalize();
    const { center, radius: r } = model.frame;
    const target = new THREE.Vector3(...center);
    return { pos: target.clone().add(dir.multiplyScalar(r * 2.4)), target };
  };

  const fly_to = (toPos: THREE.Vector3, toTarget: THREE.Vector3) => {
    const c = controls.current;
    if (!c) return;
    const dist = camera.position.distanceTo(toPos);
    flight.current = {
      fromPos: camera.position.clone(),
      fromTarget: c.target.clone(),
      toPos,
      toTarget,
      t: 0,
      duration: reducedMotion ? 0 : THREE.MathUtils.clamp(0.7 + dist / (radius * 3), 0.8, 1.8),
    };
  };

  // Restore the persisted pose for this repository, else the overview. A
  // rescan of the same repository (files changed) keeps the current view.
  const shownRoot = useRef<string | null>(null);
  useEffect(() => {
    const root = model.scene.repo.root;
    if (shownRoot.current === root) return;
    shownRoot.current = root;
    let pose = overview_pose();
    try {
      const saved = parse_pose(localStorage.getItem(camera_key(model)));
      if (saved) pose = { pos: new THREE.Vector3(...saved.pos), target: new THREE.Vector3(...saved.target) };
    } catch {
      /* storage unavailable: start from the overview */
    }
    camera.position.copy(pose.pos);
    controls.current?.target.copy(pose.target);
    controls.current?.update();
    flight.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  useEffect(() => {
    if (!request) return;
    if (request.kind === 'overview') {
      const p = overview_pose();
      fly_to(p.pos, p.target);
      return;
    }
    const node = model.nodes[request.index];
    const target = new THREE.Vector3(...node.pos);
    const focusIdx = node.kind === 'file' ? request.index : request.index;
    const span = node.kind === 'file' ? 7 : Math.max(8, model.local_radius(focusIdx) * 2.2);
    // Approach from the current viewing direction so the motion feels continuous.
    const dir = camera.position.clone().sub(controls.current?.target ?? new THREE.Vector3()).normalize();
    if (dir.lengthSq() < 0.5) dir.set(0.3, 0.4, 1).normalize();
    fly_to(target.clone().add(dir.multiplyScalar(span)), target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.seq]);

  const save = useRef<number | undefined>(undefined);
  const persist = () => {
    window.clearTimeout(save.current);
    save.current = window.setTimeout(() => {
      const c = controls.current;
      if (!c) return;
      try {
        localStorage.setItem(
          camera_key(model),
          JSON.stringify({ pos: camera.position.toArray(), target: c.target.toArray() }),
        );
      } catch {
        /* storage unavailable */
      }
    }, 400);
  };

  useFrame((_, dt) => {
    const f = flight.current;
    const c = controls.current;
    if (!f || !c) return;
    f.t = f.duration === 0 ? 1 : Math.min(1, f.t + dt / f.duration);
    const k = ease(f.t);
    camera.position.lerpVectors(f.fromPos, f.toPos, k);
    c.target.lerpVectors(f.fromTarget, f.toTarget, k);
    c.update();
    if (f.t >= 1) {
      flight.current = null;
      persist();
    }
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping={!reducedMotion}
      dampingFactor={0.08}
      rotateSpeed={0.55}
      zoomSpeed={0.8}
      panSpeed={0.7}
      minDistance={0.8}
      maxDistance={radius * 6}
      onStart={() => (flight.current = null)}
      onEnd={persist}
    />
  );
}
