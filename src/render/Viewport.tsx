import { FOV } from './framing';
import { Canvas, useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { SceneModel } from '../scene/model';
import { idUnit } from '../scene/model';
import { useSpectra } from '../state/store';
import { palette } from '../theme';
import { ProtectedRings } from './ProtectedRings';
import { CameraRig } from './CameraRig';
import { AgentCores, AgentTags } from './cores/AgentCores';
import { GuardianCore, GuardianTag } from './cores/GuardianCore';
import { Comets } from './Comets';
import { LabelOverlay, LabelProjector } from './Labels';
import { ReplayMarks } from './ReplayMarks';
import { RiskProjector, RiskTags } from './RiskTags';
import { SpatialScene } from './SpatialScene';

/** Very faint, distant dust: gives the obsidian volume a sense of depth. */
function Dust({ radius }: { radius: number }) {
  const geo = useMemo(() => {
    const n = 900;
    const p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const s = String(i);
      const u = idUnit(s, 1) * 2 - 1;
      const phi = idUnit(s, 2) * Math.PI * 2;
      const r = radius * (2.2 + 3 * idUnit(s, 3));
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
function FrameMeter({ onSample }: { onSample: (fps: number) => void }) {
  const acc = useRef({ t: 0, frames: 0 });
  useFrame((_, dt) => {
    acc.current.t += dt;
    acc.current.frames++;
    if (acc.current.t >= 1) {
      onSample(acc.current.frames / acc.current.t);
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
  onFps,
  paused = false,
}: {
  model: SceneModel;
  onFps: (fps: number) => void;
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
        <Dust radius={Math.max(20, model.scene.stats.radius)} />
        <SpatialScene model={model} />
        <Comets model={model} />
        <ProtectedRings model={model} />
        <GuardianCore model={model} />
        <AgentCores model={model} />
        <ReplayMarks model={model} />
        <RiskProjector model={model} />
        <LabelProjector model={model} />
        <CameraRig model={model} />
        <FrameMeter onSample={onFps} />
      </Canvas>
      <LabelOverlay model={model} />
      <RiskTags model={model} />
      <GuardianTag model={model} />
      <AgentTags model={model} />
    </>
  );
}
