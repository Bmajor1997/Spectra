import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import { create } from 'zustand';
import { AGENT_NAME } from '../../agents/conversation';
import { GROUP_PAST, assignmentOf } from '../../agents/grouping';
import { MAX_SPHERES, crew, marks, stateText, visits, type Mark, type Presence } from '../../agents/presence';
import { bridge } from '../../bridge';
import { Flight, Trail } from '../../scene/flight';
import { drawnAt, joinedFolders } from '../../scene/lens';
import { idUnit, starRadius, type SceneModel } from '../../scene/model';
import { useAgents } from '../../state/agents';
import { useExchanges, usePresences } from '../../state/lens';
import { useShell } from '../../state/shell';
import { useSpectra } from '../../state/store';
import { viewOf } from '../../state/views';
import { core, identity } from '../../theme';
import { agentMenu, openAgent, showAgent } from '../../ui/menus';
import { useBoard } from '../../ui/useBoard';
import { clear } from './clear';
import { CoreField, TrailField } from './field';
import { AGENT_LOOK, RING, detail } from './look';
import { CoreTag, forget, place, pointerActions, spots, useCore } from './tags';

/** Folders whose agents share a core, because from here they are too close together to tell apart. */
const useJoined = create<{ model: SceneModel | null; folders: ReadonlySet<number> }>(() => ({
  model: null,
  folders: new Set(),
}));

/** The cores to draw. Past six agents, those close together on screen share one, until the view comes nearer. */
function useMarks(model: SceneModel): { all: Presence[]; list: Mark[] } {
  const all = usePresences(model);
  const joined = useJoined((s) => (s.model === model ? s.folders : null));
  return useMemo(
    () => ({ all, list: marks(all, joined ? (n) => drawnAt(model, joined, n) : undefined) }),
    [all, joined, model],
  );
}

/** What it works on, from the assignment board (desktop only). Asked for only while the card is open. */
function Assignment({ presence: p }: { presence: Presence }) {
  const { board, error } = useBoard(p.key.slice(0, p.key.lastIndexOf('/')));
  return <>{error ? 'could not be read' : !board ? '…' : (assignmentOf(board.items, p)?.title ?? 'none')}</>;
}

function cardOf(p: Mark, model: SceneModel, past: boolean) {
  const c = past ? undefined : useAgents.getState().conversations.get(p.key);
  const recent = c?.entries.filter((e) => e.speaker !== 'human').at(-1);
  const facts: [string, ReactNode][] = [
    ['Agent', `${AGENT_NAME[p.agent]} ${p.id}`],
    ['State', stateText(p) + (p.note ? ` · ${p.note}` : '')],
    ['Last at', model.nodes[p.node]?.path || model.scene.repo.name],
  ];
  if (p.others.length)
    facts.push(['Also here', p.others.map((o) => `${o.id}${o.state === 'idle' ? '' : ` (${o.state})`}`).join(', ')]);
  if (recent) facts.push(['Latest', recent.text.split('\n')[0].slice(0, 120)]);
  if (!past && bridge.kind === 'tauri') facts.push(['Assignment', <Assignment key="a" presence={p} />]);
  if (p.state === 'quarantined')
    facts.push(['Guardian', 'holds it until you release it. Right-click for the incident']);
  if (past) facts.push(['From', 'the record, at Replay’s cursor']);
  return facts;
}

/** The agents' names over the canvas. */
export function AgentTags({ model }: { model: SceneModel }) {
  const { list } = useMarks(model);
  const past = useShell((s) => s.workspace === 'replay');
  return (
    <div className="label-layer" role="group" aria-label="Agents on the map">
      {list.map((p) => {
        const several = p.others.length > 0;
        const state = p.state === 'working' ? '' : stateText(p);
        return (
          <CoreTag
            key={p.key}
            id={p.key}
            className={`core-tag--${p.agent} is-${p.state}`}
            label={`${several ? `${p.others.length + 1} agents, ${[p, ...p.others].map((o) => `${o.id} ${stateText(o)}`).join(', ')}` : `${AGENT_NAME[p.agent]} ${p.id}, ${stateText(p)}${p.note ? ` (${p.note})` : ''}`}, at ${model.nodes[p.node]?.path || model.scene.repo.name}`}
            facts={cardOf(p, model, past)}
            menu={() => agentMenu(p, p.others)}
            onOpen={() => openAgent(p)}
            onLocate={() => showAgent(p)}
          >
            {several ? crew(p) : p.id}
            {state && <span className="core-tag__state"> · {state}</span>}
            {!several && <span className="core-tag__who">{AGENT_NAME[p.agent]}</span>}
          </CoreTag>
        );
      })}
    </div>
  );
}

/** What moves of one core, kept from frame to frame and never in React. */
interface Body {
  flight: Flight;
  trail: Trail;
  /** The session's last transcript entry already followed. */
  seen: number;
  home: THREE.Vector3;
  shown: THREE.Vector3;
  energy: number;
  turn: number;
  /** Pushed aside, in pixels, so that cores near each other are all seen. */
  push: { x: number; y: number };
  /** Where its flames point. */
  wind: { x: number; y: number };
  /** At a meeting: on its left (-1) or right (1), and how far it got there. */
  side: number;
  beside: number;
  /** Seconds since it arrived somewhere or completed; past the ripple's time there is none. */
  ripple: number;
  dropped: number;
}

/**
 * One core per agent session, resting beside the file it was last observed at. When the session reports another
 * file its core goes there, through each file in between, with a trail that fades behind it. When Spectra carries
 * a message from one agent to another the two meet halfway and return. Nothing else moves them.
 */
export function AgentCores({ model }: { model: SceneModel }) {
  const { all, list } = useMarks(model);
  const meetings = useExchanges((s) => s.meetings);
  const { size, gl } = useThree();
  const still = useSpectra((s) => s.prefs.reducedMotion || s.prefs.pauseAnimation);
  const contrast = useSpectra((s) => s.prefs.highContrast);
  const glow = useSpectra((s) => s.prefs.glow);
  const view = useShell((s) => viewOf(s.workspace).id);
  const past = useShell((s) => s.workspace === 'replay');
  const bodies = useMemo(() => new Map<string, Body>(), []);
  const was = useRef(new Map<string, Mark>());
  const marksNow = useRef<Mark[]>(list);
  const clock = useRef(0);

  const field = useMemo(() => new CoreField(MAX_SPHERES), []);
  const trails = useMemo(() => new TrailField(MAX_SPHERES * core.trailPoints), []);
  useEffect(
    () => () => {
      field.dispose();
      trails.dispose();
    },
    [field, trails],
  );

  // Where each core has to go, whenever an agent did something.
  useEffect(() => {
    marksNow.current = list;
    const place3 = (node: number) => new THREE.Vector3(...model.nodes[node].pos);
    const drawn = new Map(list.map((m) => [m.id, m]));
    const keys = new Set(list.map((m) => m.key));
    for (const key of bodies.keys())
      if (!keys.has(key)) {
        bodies.delete(key);
        forget(key);
      }
    for (const m of list) {
      const home = place3(m.node);
      const entries = past ? [] : (useAgents.getState().conversations.get(m.key)?.entries ?? []);
      let b = bodies.get(m.key);
      if (!b) {
        // First seen here: it did not come from anywhere, so it only appears.
        b = {
          flight: new Flight(home, new THREE.Vector3(...model.frame.center), model.frame.radius),
          trail: new Trail(core.trailPoints, core.trailSeconds),
          seen: entries.at(-1)?.id ?? 0,
          home,
          shown: home.clone(),
          energy: 0,
          turn: idUnit(m.id),
          push: { x: 0, y: 0 },
          wind: { x: 0, y: 1 },
          side: 0,
          beside: 0,
          ripple: 0,
          dropped: 0,
        };
        bodies.set(m.key, b);
      }
      b.home = home;
      const { nodes, last } = visits(entries, model.byPath, b.seen);
      b.seen = last;
      const before = was.current.get(m.key);
      if (m.state === 'completed' && before && before.state !== 'completed') b.ripple = 0;
      if (still) {
        b.flight.jump(home);
        continue;
      }
      const met = meetings.find((x) => x.from === m.id || x.to === m.id);
      const other = met && drawn.get(met.from === m.id ? met.to : met.from);
      if (met && other && !m.others.length && !other.others.length) {
        b.side = met.from === m.id ? -1 : 1;
        b.flight.go(home.clone().lerp(place3(other.node), 0.5));
        continue;
      }
      b.side = 0;
      if (!AGENT_LOOK[m.state].moves) {
        // Held or stopped: it stays with its last file and does not travel, however it got there.
        b.flight.jump(home);
        b.trail.clear();
        continue;
      }
      if (!m.others.length && drawnHere(m, all)) for (const n of nodes) b.flight.go(place3(n));
      b.flight.go(home);
    }
    was.current = new Map(list.map((m) => [m.key, m]));
  }, [list, all, meetings, model, still, past, bodies]);

  const { right, up, eye, last } = useMemo(
    () => ({
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      eye: new THREE.Vector3(),
      last: new THREE.Vector3(),
    }),
    [],
  );
  const since = useRef(1);
  useFrame(({ camera }, delta) => {
    const dt = Math.min(delta, 0.1);
    if (!still) clock.current += dt;
    const now = clock.current;
    const cam = camera as THREE.PerspectiveCamera;
    const perPixel = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;

    // Who shares a core from here, a few times a second.
    since.current += delta;
    if (since.current >= 0.25) {
      since.current = 0;
      const { model: known, folders } = useJoined.getState();
      const before = known === model ? folders : new Set<number>();
      const next =
        all.length > GROUP_PAST
          ? joinedFolders(
              model,
              all.map((p) => p.node),
              (i) => Math.max(0.1, eye.fromArray(model.nodes[i].pos).distanceTo(cam.position)) * perPixel,
              before,
            )
          : new Set<number>();
      if (known !== model || next.size !== before.size || [...next].some((f) => !before.has(f)))
        useJoined.setState({ model, folders: next });
    }

    field.uniforms.uTime.value = now;
    // In Review the changed files are the news, in Guardian the protection.
    const loud = view === 'review' ? 0.55 : view === 'guardian' ? 0.75 : 1;
    field.uniforms.uGlow.value = core.glow * Math.min(1.5, glow) * loud;
    field.uniforms.uContrast.value = contrast ? 1.6 : 1;
    trails.mesh.material.uniforms.uOpacity.value = core.trailOpacity * loud;
    trails.begin();
    right.setFromMatrixColumn(cam.matrixWorld, 0);
    up.setFromMatrixColumn(cam.matrixWorld, 1);
    // How near the view is compared with the whole map at once (CameraRig's overview).
    const whole = model.frame.radius * 2.4;
    const { hovered, focused } = useCore.getState();
    const rested: { x: number; y: number; r: number }[] = [];
    const watch = spots.get('guardian');
    if (watch) rested.push(watch);
    let count = 0;
    marksNow.current.forEach((m, rank) => {
      const b = bodies.get(m.key);
      const node = model.nodes[m.node];
      if (!b || !node || count >= MAX_SPHERES) return;
      const look = AGENT_LOOK[m.state];
      if (b.flight.step(dt)) b.ripple = 0;
      b.ripple += dt;

      const distance = Math.max(0.1, cam.position.distanceTo(b.flight.at));
      const px = distance * perPixel;
      const far = THREE.MathUtils.smoothstep(distance, whole * 1.25, whole * 1.9);
      // One with something to say keeps the size that its sign needs.
      const least =
        look.badge && m.state !== 'completed' ? core.minPx : THREE.MathUtils.lerp(core.minPx, core.farPx, far);
      const rpx = THREE.MathUtils.clamp(core.radius / px, least, core.maxPx);
      const r = rpx * px;
      const ease = still ? 1 : 1 - Math.exp(-dt * 5);
      b.beside += (b.side - b.beside) * ease;
      const gap = starRadius(node) + r * 1.5;
      last.copy(b.shown);
      // Beside the star, never over it: up and to the right, clear of the file's own label, level with the star.
      b.shown
        .copy(b.flight.at)
        .addScaledVector(right, gap + b.beside * r * 2.1)
        .addScaledVector(up, gap + 7 * px);
      // Those at rest make room for one another, the more pressing one keeping its place.
      if (!b.flight.moving) {
        eye.copy(b.shown).project(cam);
        const x = (eye.x * 0.5 + 0.5) * size.width;
        const y = (-eye.y * 0.5 + 0.5) * size.height;
        // Guardian's containment around it needs its room too.
        const room = look.ring === RING.containment ? rpx * 1.35 : rpx;
        const to = clear(x, y, room, rested);
        rested.push({ ...to, r: room });
        b.push.x += (to.x - x - b.push.x) * ease;
        b.push.y += (y - to.y - b.push.y) * ease;
      } else {
        b.push.x -= b.push.x * ease;
        b.push.y -= b.push.y * ease;
      }
      b.shown.addScaledVector(right, b.push.x * px).addScaledVector(up, b.push.y * px);
      // On the way the flames stream behind it.
      last.sub(b.shown);
      const speed = b.flight.moving && dt > 0 ? Math.min(1, last.length() / (dt * r * 12)) : 0;
      if (speed > 0) last.normalize();
      const toward = still ? 1 : 1 - Math.exp(-dt * 7);
      b.wind.x += (last.dot(right) * speed - b.wind.x) * toward;
      b.wind.y += (last.dot(up) * speed + (1 - speed) - b.wind.y) * toward;

      // The trail is where the core was drawn, only while it was on its way.
      if (b.flight.moving && now - b.dropped > core.trailSeconds / core.trailPoints) {
        b.trail.add(b.shown, now);
        b.dropped = now;
      }
      if (!still) trails.put(b.trail.read(now), identity[m.agent], r * 2 * core.trailWidth, cam.position);

      b.energy += ((look.energy + (b.flight.moving ? 0.15 : 0)) * loud - b.energy) * ease;
      if (!still) b.turn = (b.turn + dt * core.spin * look.turns * loud) % 1;
      const phase = look.pulses === 'together' ? 0 : idUnit(m.id, 3);
      const pulse =
        still || look.pulses === 'no'
          ? 0
          : 0.5 + 0.5 * Math.sin((now / core.pulse + phase) * Math.PI * 2 * (look.pulses === 'together' ? 2 : 1));
      const mine = identity[m.agent];
      const mixed = m.others.find((o) => o.agent !== m.agent);
      field.put(
        count++,
        {
          at: b.shown,
          r,
          who: mine,
          other: mixed ? identity[mixed.agent] : undefined,
          shared: m.others.length > 0,
          look,
          energy: b.energy,
          turn: b.turn,
          detail: detail(rpx, core.detailPx),
          ripple: still || b.ripple > core.ripple ? 0 : b.ripple / core.ripple,
          pulse,
          seed: idUnit(m.id, 5),
          focus: focused === m.key,
          wind: b.wind,
        },
        cam.quaternion,
      );
      eye.copy(b.shown).project(cam);
      const seen = eye.z > -1 && eye.z < 1 && Math.abs(eye.x) < 1.03 && Math.abs(eye.y) < 1.03;
      place(
        m.key,
        {
          x: (eye.x * 0.5 + 0.5) * size.width,
          y: (-eye.y * 0.5 + 0.5) * size.height,
          r: rpx,
          seen,
          far: far > 0.5 && !look.badge,
          must:
            AGENT_LOOK[m.state].ring === RING.containment ||
            m.state === 'failed' ||
            m.state === 'blocked' ||
            hovered === m.key ||
            focused === m.key,
          rank,
        },
        size,
      );
    });
    field.commit(count);
    trails.commit();
  });

  // Picking by distance to each core: exact for a round thing, and nothing to keep in step.
  useEffect(() => {
    const at = new THREE.Vector3();
    field.mesh.raycast = (ray, hits) => {
      marksNow.current.forEach((m, instanceId) => {
        const b = bodies.get(m.key);
        if (!b) return;
        const cam = ray.camera as THREE.PerspectiveCamera;
        const distance = cam.position.distanceTo(b.shown);
        const px = (2 * distance * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
        const r = THREE.MathUtils.clamp(core.radius, core.minPx * px, core.maxPx * px) * 1.3;
        ray.ray.closestPointToPoint(b.shown, at);
        // Drawn over the stars, so chosen before them.
        if (at.distanceTo(b.shown) <= r)
          hits.push({ distance: 0.01 + instanceId * 1e-4, point: b.shown.clone(), object: field.mesh, instanceId });
      });
    };
  }, [field, bodies, size.height]);

  const on = (e: ThreeEvent<MouseEvent>, what: 'onClick' | 'onDoubleClick' | 'onContextMenu' | 'onOver') => {
    const m = e.instanceId === undefined ? undefined : marksNow.current[e.instanceId];
    if (!m) return;
    e.stopPropagation();
    const act = pointerActions(m.key, {
      open: () => openAgent(m),
      locate: () => showAgent(m),
      menu: () => agentMenu(m, m.others),
      label: m.id,
    });
    if (what === 'onContextMenu') act.onContextMenu(pointerOf(e, gl.domElement));
    else act[what]();
    if (what === 'onOver') gl.domElement.style.cursor = 'pointer';
  };
  return (
    <>
      <primitive object={trails.mesh} />
      <primitive
        object={field.mesh}
        onClick={(e: ThreeEvent<MouseEvent>) => on(e, 'onClick')}
        onDoubleClick={(e: ThreeEvent<MouseEvent>) => on(e, 'onDoubleClick')}
        onContextMenu={(e: ThreeEvent<MouseEvent>) => on(e, 'onContextMenu')}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => on(e, 'onOver')}
        onPointerOut={() => {
          useCore.setState({ hovered: null });
          gl.domElement.style.cursor = '';
        }}
      />
    </>
  );
}

/** The canvas event as the menu wants it. */
export const pointerOf = (e: ThreeEvent<MouseEvent>, canvas: Element) => ({
  clientX: e.nativeEvent.clientX,
  clientY: e.nativeEvent.clientY,
  preventDefault: () => e.nativeEvent.preventDefault(),
  currentTarget: canvas,
});

/** The core stands at its own star, not at a folder it shares. */
const drawnHere = (m: Mark, all: readonly Presence[]) => all.find((p) => p.key === m.key)?.node === m.node;
