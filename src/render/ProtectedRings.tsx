import { useFrame, useThree } from '@react-three/fiber';
import { useRef } from 'react';
import * as THREE from 'three';
import { starRadius, type SceneModel } from '../scene/model';
import { useAffectedNodes, useProtectedNodes } from '../state/lens';
import { palette } from '../theme';

/** Rings drawn at once. The Guardian page gives the number of all. */
const MAX_RINGS = 60;
const MIN_PX = 6;

/** Marks around stars that keep their size on screen. `sides`: a ring, or with four a diamond, so they differ without colour. */
function Rings({ model, nodes, color, sides, reach }: { model: SceneModel; nodes: readonly number[]; color: string; sides: number; reach: number }) {
  const group = useRef<THREE.Group>(null);
  const { size } = useThree();
  useFrame(({ camera }) => {
    const cam = camera as THREE.PerspectiveCamera;
    const scale = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
    group.current?.children.forEach((c) => {
      c.quaternion.copy(cam.quaternion);
      c.scale.setScalar(Math.max(c.userData.r as number, MIN_PX * (reach / 2.2) * scale * cam.position.distanceTo(c.position)));
    });
  });
  if (!nodes.length) return null;
  return (
    <group ref={group}>
      {nodes.slice(0, MAX_RINGS).map((i) => {
        const n = model.nodes[i];
        return (
          <mesh key={n.id} position={n.pos} userData={{ r: starRadius(n) * reach }} renderOrder={5} raycast={() => null}>
            <ringGeometry args={[1, 1.22, sides]} />
            <meshBasicMaterial
              color={color}
              transparent
              opacity={0.85}
              depthWrite={false}
              side={THREE.DoubleSide}
            />
          </mesh>
        );
      })}
    </group>
  );
}

/** In the Guardian view: a silver ring around each file and folder Guardian refuses to save or stage. */
export function ProtectedRings({ model }: { model: SceneModel }) {
  return <Rings model={model} nodes={useProtectedNodes(model)} color={palette.guardian} sides={40} reach={2.2} />;
}

/** In every view: a red diamond around each file a quarantined agent reported changing. */
export function AffectedMarks({ model }: { model: SceneModel }) {
  return <Rings model={model} nodes={useAffectedNodes(model)} color={palette.incident} sides={4} reach={3.4} />;
}
