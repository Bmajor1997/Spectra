import { useFrame, useThree } from '@react-three/fiber';
import { useRef } from 'react';
import * as THREE from 'three';
import { node_radius, type SceneModel } from '../scene/model';
import { useProtectedNodes } from '../state/lens';
import { palette } from '../theme';

/** Rings drawn at once. The Guardian page gives the number of all. */
const MAX_RINGS = 60;
const MIN_PX = 6;

/** In the Guardian view: a silver ring around each file and folder Guardian refuses to save or stage. */
export function ProtectedMarks({ model }: { model: SceneModel }) {
  const nodes = useProtectedNodes(model);
  const group = useRef<THREE.Group>(null);
  const { size } = useThree();
  useFrame(({ camera }) => {
    const cam = camera as THREE.PerspectiveCamera;
    const scale = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
    group.current?.children.forEach((c) => {
      c.quaternion.copy(cam.quaternion);
      c.scale.setScalar(Math.max(c.userData.r as number, MIN_PX * scale * cam.position.distanceTo(c.position)));
    });
  });
  if (!nodes.length) return null;
  return (
    <group ref={group}>
      {nodes.slice(0, MAX_RINGS).map((i) => {
        const n = model.nodes[i];
        return (
          <mesh key={n.id} position={n.pos} userData={{ r: node_radius(n) * 2.2 }} renderOrder={5} raycast={() => null}>
            <ringGeometry args={[1, 1.22, 40]} />
            <meshBasicMaterial
              color={palette.guardian}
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
