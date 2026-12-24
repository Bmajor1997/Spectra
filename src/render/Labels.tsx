import { useFrame, useThree } from '@react-three/fiber';
import { useMemo } from 'react';
import * as THREE from 'three';
import { label_priority } from '../scene/labels';
import type { SceneModel } from '../scene/model';
import { useEmphasized, useMapFilter, useProtectedNodes } from '../state/lens';
import { useSpectra } from '../state/store';


/**
 * Label elements live in ONE ordinary DOM overlay (rendered outside the
 * canvas). A projector inside the canvas writes their screen positions each
 * frame imperatively: no per-label React roots, no re-render per frame.
 */
const registry = new Map<number, HTMLElement>();
/** Screen boxes of the cores and their names, written by render/cores each frame: file labels give way to them. */
export const taken = new Map<string, number[]>();
/** Stars whose risk label has their name on it (render/RiskTags). */
export const named = new Set<number>();
/** Current label indices in priority order (written by LabelOverlay). */
let priority: number[] = [];

function useLabelIndices(model: SceneModel): number[] {
  const { only } = useMapFilter(model);
  const guarded = useProtectedNodes(model);
  const lit = useEmphasized(model);
  // The files the open view is about, by name.
  const marked = useMemo(
    () => (guarded.length ? guarded : [...(lit ?? [])].filter((i) => model.nodes[i].kind === 'file')),
    [guarded, lit, model],
  );
  const focus = useSpectra((s) => s.focus);
  const hovered = useSpectra((s) => s.hovered);
  const selected = useSpectra((s) => s.selected);
  const showLabels = useSpectra((s) => s.prefs.showLabels);
  const expanded = useSpectra((s) => s.expanded);
  const activity = useSpectra((s) => s.activity);
  const activityVersion = useSpectra((s) => s.activityVersion);
  return useMemo(() => {
    const now = performance.now() / 1000;
    return label_priority(model, {
      focus,
      selected,
      hovered,
      showLabels,
      problems: activity.problems().map((p) => p.node),
      active: activity.active(now),
      expanded,
      only,
      marked: marked.slice(0, 12),
    });
    // activityVersion: re-rank when real events arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, focus, selected, hovered, showLabels, expanded, activity, activityVersion, only, marked]);
}

export function LabelOverlay({ model }: { model: SceneModel }) {
  const indices = useLabelIndices(model);
  priority = indices;
  const hovered = useSpectra((s) => s.hovered);
  const selected = useSpectra((s) => s.selected);
  return (
    <div className="label-layer" aria-hidden="true">
      {indices.map((i) => {
        const n = model.nodes[i];
        const active = i === hovered || i === selected ? ' label--active' : '';
        return (
          <div
            key={n.id}
            className={`label label--${n.kind}${active}`}
            ref={(el) => {
              if (el) registry.set(i, el);
              else registry.delete(i);
            }}
          >
            <span className="label__name">{n.name}</span>
            {n.kind !== 'file' && n.files > 0 && <span className="label__meta">{n.files}</span>}
            {n.change && <span className="label__change">{n.change[0].toUpperCase()}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** Lives inside the Canvas; projects registered labels every frame. */
export function LabelProjector({ model }: { model: SceneModel }) {
  const { camera, size } = useThree();
  const v = useMemo(() => new THREE.Vector3(), []);
  const placed: number[][] = [];
  useFrame(() => {
    placed.length = 0;
    placed.push(...taken.values());
    for (const i of priority) {
      const el = registry.get(i);
      if (!el) continue;
      const n = model.nodes[i];
      if (!n) continue;
      v.set(n.pos[0], n.pos[1], n.pos[2]).project(camera);
      const visible = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2;
      if (!visible || named.has(i)) {
        el.style.opacity = '0';
        continue;
      }
      const x = (v.x * 0.5 + 0.5) * size.width;
      const y = (-v.y * 0.5 + 0.5) * size.height;
      // Greedy collision avoidance: lower-priority labels yield.
      const w = el.offsetWidth || 60;
      const r = [x + 8, y - 9, x + 12 + w, y + 9];
      if (placed.some((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1])) {
        el.style.opacity = '0';
        continue;
      }
      placed.push(r);
      el.style.opacity = '';
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    }
  });
  return null;
}
