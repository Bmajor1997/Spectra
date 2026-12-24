import { Line } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef, type ComponentRef } from 'react';
import * as THREE from 'three';
import type { SceneModel } from '../scene/model';
import type { AgentKind } from '../bridge';
import { MAX_TRAILS, useExchangeFeed, useExchanges, useTrails } from '../state/lens';
import { useShell } from '../state/shell';
import { useSpectra } from '../state/store';
import { viewOf } from '../state/views';
import { palette } from '../theme';
import { spots } from './AgentSpheres';

const COLOR = { 'claude-code': palette.claude, codex: palette.codex } as const;
/** Lines are looked at, never clicked: the stars under them are. */
const noPick = () => null;

/** A still, thin line through the files of one run, fading toward the first. Nothing moves along it. */
function TrailLine({ agent, files, model }: { agent: AgentKind; files: string; model: SceneModel }) {
  const { points, colors } = useMemo(() => {
    const stops = files.split(',').map((i) => new THREE.Vector3(...model.nodes[Number(i)].pos));
    // Each stretch bends outward, as the silk does, so that a trail reads as a path and not as a beam.
    const centre = new THREE.Vector3(...model.nodes[0].pos);
    const bent = stops.flatMap((to, i) => {
      if (!i) return [to];
      const from = stops[i - 1];
      const mid = from.clone().lerp(to, 0.5);
      const out = mid.clone().sub(centre).normalize();
      return [mid.addScaledVector(out, from.distanceTo(to) * 0.18), to];
    });
    const points = new THREE.CatmullRomCurve3(bent, false, 'centripetal').getPoints((bent.length - 1) * 12);
    const color = new THREE.Color(COLOR[agent]);
    const back = new THREE.Color(palette.obsidian);
    return {
      points,
      colors: points.map((_, i) => back.clone().lerp(color, 0.2 + 0.6 * (i / (points.length - 1)))),
    };
  }, [agent, files, model]);
  return (
    <Line
      points={points}
      vertexColors={colors}
      lineWidth={1.3}
      transparent
      opacity={0.75}
      depthWrite={false}
      renderOrder={4}
      raycast={noPick}
    />
  );
}

const STEPS = 20;

/** From one agent's sphere to the other's, in their two colours; broken and yellow while Guardian holds it. */
function ExchangeLine({ from, to, held, repoId }: { from: string; to: string; held: boolean; repoId: string }) {
  const line = useRef<ComponentRef<typeof Line>>(null!);
  const flat = useMemo(() => new Float32Array((STEPS + 1) * 3), []);
  const { mid, side, at, a, b } = useMemo(
    () => ({
      mid: new THREE.Vector3(),
      side: new THREE.Vector3(),
      at: new THREE.Vector3(),
      a: new THREE.Vector3(),
      b: new THREE.Vector3(),
    }),
    [],
  );
  const colors = useMemo(() => {
    const colour = (id: string) =>
      new THREE.Color(held ? palette.warning : COLOR[id.startsWith('CX') ? 'codex' : 'claude-code']);
    return Array.from({ length: STEPS + 1 }, (_, i) => colour(from).lerp(colour(to), i / STEPS));
  }, [from, to, held]);
  useFrame(({ camera }) => {
    const start = spots.get(`${repoId}/${from}`);
    const end = spots.get(`${repoId}/${to}`);
    // An agent without a place on the map has no line, and two that share a sphere need none.
    line.current.visible = !!start && !!end && start.distanceToSquared(end) > 1e-6;
    if (!line.current.visible) return;
    a.copy(start!);
    b.copy(end!);
    // A bow to the side, as seen, keeps it apart from the silk whichever way the line runs.
    side.copy(b).sub(a).cross(at.copy(a).sub(camera.position)).normalize();
    mid
      .copy(a)
      .lerp(b, 0.5)
      .addScaledVector(side, a.distanceTo(b) * 0.22);
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      at.set(0, 0, 0)
        .addScaledVector(a, (1 - t) * (1 - t))
        .addScaledVector(mid, 2 * t * (1 - t))
        .addScaledVector(b, t * t)
        .toArray(flat, i * 3);
    }
    line.current.geometry.setPositions(flat);
    line.current.computeLineDistances();
    if (held) {
      const px = camera.position.distanceTo(mid) * 0.012;
      line.current.material.dashSize = px;
      line.current.material.gapSize = px * 0.8;
    }
  });
  const zero = useMemo(
    () => Array.from({ length: STEPS + 1 }, (_, i): [number, number, number] => [i * 1e-3, 0, 0]),
    [],
  );
  return (
    <Line
      ref={line}
      points={zero}
      vertexColors={colors}
      lineWidth={1.5}
      dashed={held}
      transparent
      opacity={0.8}
      depthWrite={false}
      frustumCulled={false}
      renderOrder={4}
      raycast={noPick}
    />
  );
}

/** In the Agents view: the files each agent went to in its latest run, and the exchanges open between them. */
export function AgentTrails({ model }: { model: SceneModel }) {
  useExchangeFeed();
  const shown = useShell((s) => viewOf(s.workspace).id === 'agents');
  const repoId = useSpectra((s) => s.repoId);
  const trails = useTrails(model);
  const list = useExchanges((s) => s.list);
  if (!shown || !repoId) return null;
  return (
    <>
      {trails
        .filter((t) => t.nodes.length > 1)
        .slice(0, MAX_TRAILS)
        .map((t) => (
          <TrailLine key={t.presence.key} agent={t.presence.agent} files={t.nodes.join()} model={model} />
        ))}
      {list.map((x) => (
        <ExchangeLine key={`${x.from}-${x.to}-${x.held}`} {...x} repoId={repoId} />
      ))}
    </>
  );
}
