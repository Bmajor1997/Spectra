/** The scene's vertical field of view, in degrees, in a view with room beside it. */
export const FOV = 52;
/** At this shape (width / height) or wider, the whole overview fits at the normal field of view. */
const FITS = 1.35;

/**
 * Field of view for a view of this shape. A view narrowed by a panel keeps the
 * width it showed, and shows more above and below, instead of losing its sides.
 */
export function field_of_view(width: number, height: number): number {
  const aspect = width / Math.max(1, height);
  if (!(aspect > 0) || aspect >= FITS) return FOV;
  const half = Math.tan((FOV * Math.PI) / 360) * Math.min(3, FITS / aspect);
  return (Math.atan(half) * 360) / Math.PI;
}

type Point = [number, number, number];
const is_point = (v: unknown): v is Point => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/** Where the camera was, as saved; null when there is nothing usable, since one bad number would blank the map. */
export function parse_pose(raw: string | null): { pos: Point; target: Point } | null {
  try {
    const { pos, target } = JSON.parse(raw ?? '{}') as { pos?: unknown; target?: unknown };
    return is_point(pos) && is_point(target) ? { pos, target } : null;
  } catch {
    return null;
  }
}
