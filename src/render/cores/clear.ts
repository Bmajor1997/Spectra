/** The nearest place on screen, straight away from the others, where a core of this size covers none of them. */
export function find_free_spot(x: number, y: number, r: number, others: readonly { x: number; y: number; r: number }[]) {
  const at = { x, y };
  // A few rounds: moving away from one can bring it to the next.
  for (let round = 0; round < 6; round++) {
    let moved = false;
    for (const o of others) {
      const need = (r + o.r) * 1.35;
      const dx = at.x - o.x;
      // At the very same place: up, as a stack.
      const dy = at.y - o.y || (dx ? 0 : -1);
      const far = Math.hypot(dx, dy);
      if (Math.hypot(at.x - o.x, at.y - o.y) >= need - 0.01) continue;
      at.x = o.x + (dx / far) * need;
      at.y = o.y + (dy / far) * need;
      moved = true;
    }
    if (!moved) break;
  }
  return at;
}
