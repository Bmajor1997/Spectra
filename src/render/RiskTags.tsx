import { useFrame, useThree } from '@react-three/fiber';
import { memo, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { create } from 'zustand';
import { format_date_time } from '../guardian/center';
import { advice_of, is_past, standing_of, type Incident } from '../guardian/incidents';
import { capitalize, counts_text, file_at, join_labels, label_of, risks_in, count_risks, type RiskMark } from '../scene/risks';
import { node_radius, type SceneModel } from '../scene/model';
import { useMapRisks, useRiskMarks } from '../state/lens';
import { show_risk, useRiskList } from '../state/risks';
import { useSpectra } from '../state/store';
import { pulse } from '../theme';
import { open_guardian } from '../ui/menus';
import { named, taken } from './Labels';

/** Which beacon speaks for each, where they are too close together on screen to be told apart. */
const useJoined = create<{ to: ReadonlyMap<number, number> }>(() => ({
  to: new Map(),
}));
/** Large enough on screen for their whole label. */
const useNear = create<{ nodes: ReadonlySet<number> }>(() => ({ nodes: new Set() }));
/** Its label is pointed at, or has the keyboard. */
const useOpen = create<{ node: number | null }>(() => ({ node: null }));

interface Beacon extends RiskMark {
  /** Every node it speaks for, its own first. */
  places: readonly number[];
}

function useRiskLabels(model: SceneModel): { list: Beacon[]; byId: ReadonlyMap<string, Incident> } {
  const risks = useMapRisks();
  const marks = useRiskMarks(model);
  const joined = useJoined((s) => s.to);
  const byId = useMemo(() => new Map(risks.map((r) => [r.id, r])), [risks]);
  return useMemo(() => {
    const groups = new Map<number, RiskMark[]>();
    const here = new Set(marks.map((m) => m.node));
    for (const m of marks) {
      const to = joined.get(m.node) ?? m.node;
      const leader = here.has(to) ? to : m.node;
      groups.set(leader, [...(groups.get(leader) ?? []), m]);
    }
    const list = [...groups.values()].flatMap((g): Beacon[] => {
      const all = count_risks(g.flatMap((m) => m.ids.flatMap((id) => byId.get(id) ?? [])));
      return all ? [{ ...all, node: g[0].node, direct: g[0].direct, places: g.map((m) => m.node) }] : [];
    });
    // `marks` are worst first, and so are the groups.
    return { list: list.slice(0, pulse.labels), byId };
  }, [byId, marks, joined]);
}

function open_risks(b: Beacon, risks: readonly Incident[], model: SceneModel) {
  const st = useSpectra.getState();
  const past = risks.some(is_past);
  // One place: go there, which opens its folder. Several: the list says which.
  if (b.places.length === 1) {
    if (risks.length === 1) show_risk(risks[0], file_at(model, risks[0], b.node));
    else st.focus_node(b.node, { quiet: true });
  }
  if (past) return;
  if (risks.length === 1 && b.direct) open_guardian('Threats and Incidents', risks[0].id);
  else
    useRiskList.setState({
      open: true,
      level: null,
      only: {
        ids: b.ids,
        name: b.places.length > 1 ? `${b.places.length} places` : model.nodes[b.node].path || model.scene.repo.name,
      },
    });
}

const LISTED = 3;
/** The card's width in shell.css, and a margin. */
const CARD_PX = 318;

function RiskCard({
  id,
  beacon: b,
  risks,
  every,
  model,
}: {
  id: string;
  beacon: Beacon;
  risks: Incident[];
  every: ReadonlyMap<string, Incident>;
  model: SceneModel;
}) {
  const node = model.nodes[b.node];
  const [first] = risks;
  const facts: [string, string][] = [];
  if (b.places.length > 1)
    facts.push([
      'Where',
      b.places
        .slice(0, LISTED)
        .map((n) => model.nodes[n].path || node.name)
        .join(', '),
    ]);
  else facts.push([b.direct ? 'File' : 'Folder', node.name], ['Path', node.path || '/']);
  if (risks.length === 1) {
    facts.push(['Risk', first.title]);
    if (!b.direct) facts.push(['In', file_at(model, first, b.node) ?? 'not known']);
    if (first.why[0] !== first.title) facts.push(['Why', first.why[0]]);
    facts.push(
      ['Found', first.since ? format_date_time(first.since) : 'not known'],
      ['Status', standing_of(first)],
      ['Next', advice_of(first)],
    );
  } else
    facts.push([
      'Risks',
      risks
        .slice(0, LISTED)
        .map((r) => `${capitalize(r.severity)}: ${r.title}`)
        .join('\n'),
    ]);
  // Some may have a mark of their own further in.
  const all = b.direct || b.places.length > 1 ? risks.length : risks_in(model, [...every.values()], b.node).length;
  return (
    <div className="core-card risk-card" role="tooltip" id={id}>
      <dl>
        <div>
          <dt>Severity</dt>
          <dd>{capitalize(b.worst)}</dd>
        </div>
        <div>
          <dt>Unresolved</dt>
          <dd>
            {risks.length === 1 ? '1' : counts_text(b.counts)}
            {all > risks.length && ` here, ${all} in the whole folder`}
          </dd>
        </div>
        {facts.map(([word, what]) => (
          <div key={word}>
            <dt>{word}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      {!b.direct && <p className="muted">Nothing is wrong with the folder itself: the risks are in files inside it.</p>}
    </div>
  );
}

const elements = new Map<number, HTMLElement>();

interface TagProps {
  model: SceneModel;
  beacon: Beacon;
  every: ReadonlyMap<string, Incident>;
  near: boolean;
}
/** Beacons are worked out anew while the camera moves: a label is drawn again only when it says something else. */
const same_label = (a: TagProps, b: TagProps) =>
  a.model === b.model &&
  a.every === b.every &&
  a.near === b.near &&
  a.beacon.direct === b.beacon.direct &&
  a.beacon.places.join() === b.beacon.places.join() &&
  a.beacon.ids.join() === b.beacon.ids.join();

const RiskTag = memo(function RiskTag({ model, beacon: b, every, near }: TagProps) {
  const isOpen = useOpen((s) => s.node === b.node);
  const starPointed = useSpectra((s) => s.hovered === b.node);
  const node = model.nodes[b.node];
  const risks = b.ids.flatMap((id) => every.get(id) ?? []);
  const id = `risk-card-${b.node}`;
  const where = b.places.length > 1 ? `${b.places.length} places` : node.path || model.scene.repo.name;
  const shown = isOpen || starPointed;
  return (
    <div
      className={`risk-tag risk--${b.worst}`}
      style={{ visibility: 'hidden' }}
      ref={(el) => {
        if (el) elements.set(b.node, el);
        else elements.delete(b.node);
      }}
    >
      <button
        className="risk-tag__label"
        aria-describedby={shown ? id : undefined}
        onClick={() => open_risks(b, risks, model)}
        onPointerEnter={() => useOpen.setState({ node: b.node })}
        onPointerLeave={() => useOpen.setState({ node: null })}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && useOpen.setState({ node: b.node })}
        onBlur={() => useOpen.setState({ node: null })}
      >
        {near && <span className="risk-tag__name">{node.name}</span>}
        <span className="risk-tag__risk">
          <span className="risk-dot" aria-hidden="true" />
          {label_of(b, near, b.places.length)}
        </span>
        <span className="visually-hidden">{`. ${label_of(b, true, b.places.length)}, ${where}: ${risks.length > 1 ? counts_text(b.counts) : (risks[0]?.title ?? '')}`}</span>
      </button>
      {shown && <RiskCard id={id} beacon={b} risks={risks} every={every} model={model} />}
    </div>
  );
}, same_label);

/** A label for each marked star: steady words beside the pulse, and a real button. */
export function RiskTags({ model }: { model: SceneModel }) {
  const { list, byId } = useRiskLabels(model);
  const near = useNear((s) => s.nodes);
  beacons = list;
  if (!list.length) return null;
  return (
    <div className="label-layer" role="group" aria-label="Security risks on the map">
      {list.map((b) => (
        <RiskTag
          key={model.nodes[b.node].id}
          model={model}
          beacon={b}
          every={byId}
          near={near.has(b.node) && b.places.length === 1}
        />
      ))}
    </div>
  );
}
/** What is drawn now, for the projector: worst first. */
let beacons: readonly Beacon[] = [];

type Box = readonly [number, number, number, number];
const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** Inside the canvas: puts each label beside its star every frame, and joins beacons a few times a second. */
export function RiskProjector({ model }: { model: SceneModel }) {
  const { camera, size } = useThree();
  const marks = useRiskMarks(model);
  const v = useMemo(() => new THREE.Vector3(), []);
  const since = useRef(1);
  /** The side each label is on: it keeps it for as long as there is room. */
  const sides = useMemo(() => new Map<number, number>(), []);
  /** Boxes written last frame. */
  const written = useMemo(() => new Set<string>(), []);
  const measured = useMemo(() => new WeakMap<HTMLElement, { says: string; w: number; h: number }>(), []);
  useEffect(
    () => () => {
      written.forEach((k) => taken.delete(k));
      named.clear();
    },
    [written],
  );

  useFrame((_, dt) => {
    const cam = camera as THREE.PerspectiveCamera;
    const pixel = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / size.height;
    const at = (node: number) => {
      const n = model.nodes[node];
      if (!n) return null;
      const depth = v.fromArray(n.pos).distanceTo(cam.position);
      v.fromArray(n.pos).project(cam);
      return {
        node,
        x: (v.x * 0.5 + 0.5) * size.width,
        y: (-v.y * 0.5 + 0.5) * size.height,
        seen: v.z > -1 && v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1,
        r: node_radius(n) / (pixel * depth),
      };
    };
    since.current += dt;
    if (since.current > 0.25) {
      since.current = 0;
      const spots = marks.flatMap((m) => at(m.node) ?? []);
      const was = useJoined.getState().to;
      const to = join_labels(
        spots.filter((s) => s.seen),
        was,
        pulse.joinPx,
      );
      if (to.size !== was.size || [...to].some(([n, l]) => was.get(n) !== l)) useJoined.setState({ to });
      const before = useNear.getState().nodes;
      const near = new Set(spots.filter((s) => s.r > pulse.nearPx * (before.has(s.node) ? 0.8 : 1)).map((s) => s.node));
      if (near.size !== before.size || [...near].some((n) => !before.has(n))) useNear.setState({ nodes: near });
    }

    const others: Box[] = [];
    for (const [k, b] of taken) if (!written.has(k)) others.push(b as unknown as Box);
    written.forEach((k) => taken.delete(k));
    written.clear();
    named.clear();
    const pointed = useOpen.getState().node;
    const near = useNear.getState().nodes;
    // No label stands at another's star: it would be read as that one's.
    const placed = beacons.flatMap((b) => at(b.node) ?? []);
    for (const b of beacons) {
      const el = elements.get(b.node);
      const p = placed.find((s) => s.node === b.node);
      if (!el || !p) continue;
      el.style.visibility = p.seen ? '' : 'hidden';
      if (!p.seen) continue;
      const label = el.firstElementChild as HTMLElement;
      const says = label.textContent ?? '';
      let m = measured.get(label);
      if (m?.says !== says || !m.w) measured.set(label, (m = { says, w: label.offsetWidth, h: label.offsetHeight }));
      const w = m.w || 90;
      const h = m.h || 18;
      const whole = near.has(b.node) && b.places.length === 1;
      const away = Math.max(8, p.r + 5);
      // With its name: where the name always is. Without: under it.
      const y = whole ? -10 : 9;
      const tries: [number, number][] = [
        [away, y],
        [-away - w, y],
        [-w / 2, away + 4],
        [-w / 2, -away - h - 4],
        [away, y + h + 2],
        [away, y - h - 12],
      ];
      const box = (i: number): Box => [
        p.x + tries[i][0],
        p.y + tries[i][1],
        p.x + tries[i][0] + w,
        p.y + tries[i][1] + h,
      ];
      const free = (i: number) => {
        const x = box(i);
        return (
          x[0] > 0 &&
          x[2] < size.width &&
          x[1] > 0 &&
          x[3] < size.height &&
          !others.some((o) => overlaps(x, o)) &&
          !placed.some((s) => s !== p && s.seen && overlaps(x, [s.x - 10, s.y - 10, s.x + 10, s.y + 10]))
        );
      };
      const kept = sides.get(b.node);
      const side = kept !== undefined && free(kept) ? kept : tries.findIndex((_, i) => free(i));
      // The most serious are never left without words. For the rest there is the glow, and the list has them all.
      const shown = side >= 0 || b.worst === 'critical' || pointed === b.node;
      label.style.opacity = shown ? '' : '0';
      label.style.pointerEvents = shown ? '' : 'none';
      const i = Math.max(0, side);
      if (shown) {
        sides.set(b.node, i);
        others.push(box(i));
        taken.set(`risk ${b.node}`, [...box(i)]);
        written.add(`risk ${b.node}`);
        if (whole) named.add(b.node);
      }
      el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
      label.style.transform = `translate(${tries[i][0].toFixed(1)}px, ${tries[i][1].toFixed(1)}px)`;
      // Its card stays on the map, however narrow that is.
      el.style.setProperty('--card-x', `${Math.max(6 - p.x, Math.min(14, size.width - p.x - CARD_PX))}px`);
      el.classList.toggle('is-up', p.y > size.height - 250);
    }
  });
  return null;
}
