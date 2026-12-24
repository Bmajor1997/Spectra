import { FOV } from './framing';
import { Canvas, useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { SceneModel } from '../scene/model';
import { stable_number } from '../scene/model';
import { useSpectra } from '../state/store';
import { palette } from '../theme';
import { ProtectedMarks } from './ProtectedMarks';
import { CameraRig } from './CameraRig';
import { AgentMarkers, AgentTags } from './cores/AgentMarkers';
import { GuardianMarker, GuardianTag } from './cores/GuardianMarker';
import { AgentActivity } from './AgentActivity';
import { LabelOverlay, LabelProjector } from './Labels';
import { ReplayMarks } from './ReplayMarks';
import { RiskProjector, RiskTags } from './RiskTags';
import { SpatialScene } from './SpatialScene';

/** Very faint, distant dust: gives the obsidian volume a sense of depth. */
function Backdrop({ radius }: { radius: number }) {
  const geo = useMemo(() => {
    const n = 900;
    const p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const s = String(i);
      const u = stable_number(s, 1) * 2 - 1;
      const phi = stable_number(s, 2) * Math.PI * 2;
      const r = radius * (2.2 + 3 * stable_number(s, 3));
      const q = Math.sqrt(1 - u * u);
      p.set([r * q * Math.cos(phi), r * u, r * q * Math.sin(phi)], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    return g;
  }, [radius]);
  return (
    <points geometry={geo} frustumCulled={false}>
      <pointsMaterial
        color="#9aa3b5"
        size={1.1}
        sizeAttenuation={false}
        transparent
        opacity={0.22}
        depthWrite={false}
      />
    </points>
  );
}

/** Measures real frame rate; published to the status bar. */
function FrameMeter({ on_sample }: { on_sample: (fps: number) => void }) {
  const acc = useRef({ t: 0, frames: 0 });
  useFrame((_, dt) => {
    acc.current.t += dt;
    acc.current.frames++;
    if (acc.current.t >= 1) {
      on_sample(acc.current.frames / acc.current.t);
      acc.current = { t: 0, frames: 0 };
    }
  });
  return null;
}

/**
 * `paused`: a page covers the view. The scene stays mounted (selection, camera
 * and comets are kept) but no frames are drawn, so a hidden view costs nothing.
 */
export function Viewport({
  model,
  on_fps,
  paused = false,
}: {
  model: SceneModel;
  on_fps: (fps: number) => void;
  paused?: boolean;
}) {
  const hover = useSpectra((s) => s.hover);
  return (
    <>
      <Canvas
        className="viewport"
        frameloop={paused ? 'never' : 'always'}
        dpr={[1, 2]}
        gl={{ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false }}
        camera={{ fov: FOV, near: 0.05, far: 4000, position: [0, 0, 60] }}
        onPointerMissed={() => hover(null)}
        role="img"
        aria-label={`Spatial view of ${model.scene.repo.name}. Use the Navigator, search or the command palette to move through it by keyboard.`}
      >
        <color attach="background" args={[palette.obsidian]} />
        <Backdrop radius={Math.max(20, model.scene.stats.radius)} />
        <SpatialScene model={model} />
        <AgentActivity model={model} />
        <ProtectedMarks model={model} />
        <GuardianMarker model={model} />
        <AgentMarkers model={model} />
        <ReplayMarks model={model} />
        <RiskProjector model={model} />
        <LabelProjector model={model} />
        <CameraRig model={model} />
        <FrameMeter on_sample={on_fps} />
      </Canvas>
      <LabelOverlay model={model} />
      <RiskTags model={model} />
      <GuardianTag model={model} />
      <AgentTags model={model} />
    </>
  );
}
