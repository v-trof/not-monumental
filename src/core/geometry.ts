/** Flat geometry shared by plans, planners and physics. */

const rad = Math.PI / 180
export type Point = { x: number; y: number }
/** A turned rectangle: centre, direction of its length, length and width. */
export type Rect = Point & { yaw: number; l: number; w: number }

/** Footprint of a brick or slot. */
export const rect = (o: { pose: Point & { yaw: number }; size: { l: number; w: number } }): Rect =>
  ({ x: o.pose.x, y: o.pose.y, yaw: o.pose.yaw, l: o.size.l, w: o.size.w })

/** Overlap of two turned rectangles: the shortest push that moves `a` out of `b`, or null. */
export function overlap(a: Rect, b: Rect): { nx: number; ny: number; depth: number } | null {
  const dx = a.x - b.x, dy = a.y - b.y
  const reach = (Math.hypot(a.l, a.w) + Math.hypot(b.l, b.w)) / 2
  if (dx * dx + dy * dy > reach * reach) return null
  const ca = Math.cos(a.yaw * rad), sa = Math.sin(a.yaw * rad), cb = Math.cos(b.yaw * rad), sb = Math.sin(b.yaw * rad)
  let best: { nx: number; ny: number; depth: number } | null = null
  for (const [ux, uy] of [[ca, sa], [-sa, ca], [cb, sb], [-sb, cb]]) {
    const ra = (Math.abs(ux * ca + uy * sa) * a.l + Math.abs(-ux * sa + uy * ca) * a.w) / 2
    const rb = (Math.abs(ux * cb + uy * sb) * b.l + Math.abs(-ux * sb + uy * cb) * b.w) / 2
    const d = dx * ux + dy * uy
    const depth = ra + rb - Math.abs(d)
    if (depth <= 0) return null
    if (!best || depth < best.depth - 1e-6) best = { nx: d < 0 ? -ux : ux, ny: d < 0 ? -uy : uy, depth }
  }
  return best
}

/** Is a point within a turned rectangle? */
export const inside = (r: Rect, x: number, y: number) => {
  const c = Math.cos(r.yaw * rad), s = Math.sin(r.yaw * rad), dx = x - r.x, dy = y - r.y
  return Math.abs(c * dx + s * dy) <= r.l / 2 && Math.abs(-s * dx + c * dy) <= r.w / 2
}

/** Distance from a point to the segment a-b. */
export function pointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

const side = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)

/** Distance between two segments; 0 when they cross. */
export function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0
  return Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b))
}
