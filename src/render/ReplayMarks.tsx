import { useFrame } from '@react-three/fiber';
import { useRef } from 'react';
import * as THREE from 'three';
import type { SceneModel } from '../scene/model';
import { starRadius } from '../scene/model';
import { usePlaybackMarks } from '../state/playback';
import { useShell } from '../state/shell';
import { palette } from '../theme';

const TONE = { observed: palette.champagne, reported: '#9aa3b5', verified: palette.verified } as const;

/**
 * Replay's marks in the 3D view: a thin ring around each file the record names
 * up to the cursor, and a brighter one at the cursor. Shown only in the Replay
 * workspace. The stars themselves are today's repository: past contents and
 * positions are not reconstructed.
 */
export function ReplayMarks({ model }: { model: SceneModel }) {
  const replaying = useShell((s) => s.workspace === 'replay');
  const files = usePlaybackMarks((s) => s.files);
  const current = usePlaybackMarks((s) => s.current);
  const group = useRef<THREE.Group>(null);
  // Rings face the camera.
  useFrame(({ camera }) => group.current?.children.forEach((c) => c.quaternion.copy(camera.quaternion)));
  if (!replaying || !files.size) return null;
  const marks: { key: string; pos: [number, number, number]; r: number; color: string; strong: boolean }[] = [];
  for (const [path, source] of files) {
    const i = model.byPath.get(path);
    if (i === undefined) continue;
    const n = model.nodes[i];
    const strong = path === current;
    marks.push({
      key: path,
      pos: n.pos,
      r: starRadius(n) * (strong ? 4.2 : 3),
      color: strong ? palette.brightAmber : TONE[source],
      strong,
    });
  }
  return (
    <group ref={group}>
      {marks.map((m) => (
        <mesh key={m.key} position={m.pos} renderOrder={5}>
          <ringGeometry args={[m.r, m.r * (m.strong ? 1.22 : 1.12), 48]} />
          <meshBasicMaterial
            color={m.color}
            transparent
            opacity={m.strong ? 0.95 : 0.55}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      ))}
    </group>
  );
}
