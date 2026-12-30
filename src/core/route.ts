/** Finding ways: for a crane past the other one, and for a robot around the walls and its colleagues. */
import { selfTouch } from './clearance.ts'
import { pointToSegment, segmentDistance, type Point } from './geometry.ts'
import { ARM, ARMS, JOINT_LIMITS, TICK, driveJoint, postures, togetherSpeeds, toSite } from './robot.ts'
import { jointsOf, type ArmId, type ArmJoints, type JointId, type Pose2, type Pose3, type Site, type Wall } from './site.ts'

// --- Cranes -----------------------------------------------------------------

/** Room to keep between Pisa's parts when there is a choice. */
const GAP = 25
const JOINTS: JointId[] = ['lift', 'swing', 'elbow', 'wrist']

/** Where the other crane is, and will be on the way to its targets. */
function otherArm(site: Site, arm: ArmId): ArmJoints[] {
  const j = site.pisa[arm === 'pnp' ? 'lns' : 'pnp'].joints
  const moving = JOINTS.some(k => Math.abs(j[k].target - j[k].pos) > 1)
  return (moving ? [0, 0.25, 0.5, 0.75, 1] : [0]).map(k => {
    const at = (n: JointId) => j[n].pos + (j[n].target - j[n].pos) * k
    return { lift: at('lift'), swing: at('swing'), elbow: at('elbow'), wrist: at('wrist') }
  })
}

const clear = (arm: ArmId, mine: ArmJoints, others: ArmJoints[], gap = GAP) =>
  others.every(o => !selfTouch(arm === 'pnp' ? { pnp: mine, lns: o } : { pnp: o, lns: mine }, gap))

/** Can the crane swing straight from one posture to another? Follows the motion the joints will really make. */
function legClear(arm: ArmId, from: ArmJoints, to: ArmJoints, others: ArmJoints[]): boolean {
  const moves = togetherSpeeds(from, to).map(m => ({ ...m, j: { pos: from[m.joint], vel: 0, target: m.to } }))
  const at = { ...from }
  for (let n = 1, busy = true; busy; n++) {
    busy = false
    for (const m of moves) {
      if (!driveJoint(m.j, m.joint, m.speed, TICK)) busy = true
      at[m.joint] = m.j.pos
    }
    // Leaving a tight spot is allowed; going into one is not.
    if ((n % 2 === 0 || !busy) && !clear(arm, at, others, n < 12 ? 0 : GAP)) return false
  }
  return true
}

const seconds = (a: ArmJoints, b: ArmJoints) =>
  Math.max(...JOINTS.map(j => Math.abs(b[j] - a[j]) / JOINT_LIMITS[j].speed)) + 0.4

/** Postures to pass through when the straight way is blocked. */
const VIA = Array.from({ length: 19 }, (_, i) => i * 30 - 270).flatMap(swing => [-145, -120, -90, -60, 60, 90, 120, 145].map(elbow => ({ swing, elbow })))

/**
 * A way for a crane, at the height `cruise`, to one of the postures in
 * `goals`, without touching the rest of Pisa. `then` are tool poses it goes
 * on to from there in a straight line. Returns the postures to go through,
 * all at `cruise`, or null if there is no way at the moment.
 */
export function armRoute(site: Site, arm: ArmId, cruise: number, goals: ArmJoints[], then: Pose3[] = []): ArmJoints[] | null {
  const others = otherArm(site, arm), from = { ...jointsOf(site, arm), lift: cruise }
  const ends = goals.filter(g => {
    for (let k = 0; k <= 6; k++) if (!clear(arm, { ...g, lift: cruise + ((g.lift - cruise) * k) / 6 }, others)) return false
    return then.every(p => {
      const all = postures(site.pisa.pose, arm, p, g)
      return typeof all !== 'string' && all.some(j => Math.sign(j.elbow) === Math.sign(g.elbow) && clear(arm, j, others))
    })
  }).map(g => ({ ...g, lift: cruise }))
  if (!ends.length) return null

  for (const e of [...ends].sort((a, b) => seconds(from, a) - seconds(from, b))) if (legClear(arm, from, e, others)) return [e]
  const ways: { time: number; via: ArmJoints; end: ArmJoints }[] = []
  for (const v of VIA) for (const end of ends) {
    const via = { lift: cruise, ...v, wrist: (from.wrist + end.wrist) / 2 }
    ways.push({ time: seconds(from, via) + seconds(via, end), via, end })
  }
  ways.sort((a, b) => a.time - b.time)
  const reached = new Map<string, boolean>()
  for (const { via, end } of ways) {
    const key = `${via.swing} ${via.elbow} ${via.wrist}`
    let ok = reached.get(key)
    if (ok === undefined) reached.set(key, (ok = clear(arm, via, others) && legClear(arm, from, via, others)))
    if (ok && legClear(arm, via, end, others)) return [via, end]
  }
  return null
}

/** Could a crane work at this point with Pisa standing at `at`, while the other crane is folded away? */
export function canWorkAt(site: Site, at: Pose2, arm: ArmId, p: Pose3, otherFolded: { swing: number; elbow: number }): boolean {
  const m = toSite(at, ARMS[arm].mast)
  if (Math.hypot(p.x - m.x, p.y - m.y) > ARM.link1 + ARM.link2) return false
  const all = postures(at, arm, p, jointsOf(site, arm))
  return typeof all !== 'string' && all.some(j => clear(arm, j, [{ lift: 900, wrist: 0, ...otherFolded }], GAP + 10))
}

// --- Robots -----------------------------------------------------------------

type Box = { x0: number; x1: number; y0: number; y1: number }
const boxes = new WeakMap<Wall, Box | null>()
/** The ground the walls stand on. Robots stay outside it. */
function plot(wall: Wall): Box | null {
  let b = boxes.get(wall)
  if (b === undefined) {
    b = wall.slots.length ? { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity } : null
    if (b) for (const s of wall.slots) {
      const a = (s.pose.yaw * Math.PI) / 180, c = Math.abs(Math.cos(a)), n = Math.abs(Math.sin(a))
      const hx = (c * s.size.l + n * s.size.w) / 2, hy = (n * s.size.l + c * s.size.w) / 2
      b.x0 = Math.min(b.x0, s.pose.x - hx); b.x1 = Math.max(b.x1, s.pose.x + hx)
      b.y0 = Math.min(b.y0, s.pose.y - hy); b.y1 = Math.max(b.y1, s.pose.y + hy)
    }
    boxes.set(wall, b)
  }
  return b
}

/** Room a robot needs around its middle: beside a wall it drives past, and beside another robot that may turn. */
const WALL_ROOM = 690, ROBOT_ROOM = 1440

const boxDistance = (b: Box, p: Point, q: Point) => {
  const c = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }]
  if (p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1) return 0
  return Math.min(...c.map((a, i) => segmentDistance(p, q, a, c[(i + 1) % 4])))
}

/** Distance from a point to a path. */
export const pathDistance = (p: Point, path: Point[]) =>
  path.length < 2 ? Math.hypot(p.x - path[0].x, p.y - path[0].y) : Math.min(...path.slice(1).map((b, i) => pointToSegment(p, path[i], b)))

/** The ground another robot takes: where it is, up to where it is driving. */
export type Claim = [at: Point, goal: Point]
const near = (p: Point, c: Claim[]) => c.some(([a, b]) => pointToSegment(p, a, b) < ROBOT_ROOM)

/**
 * Poses to drive through from `from` to `to`, around the walls and what other
 * robots have claimed. Null if there is no way.
 */
export function driveRoute(site: Site, from: Pose2, to: Pose2, others: Claim[]): Pose2[] | null {
  if (near(to, others)) return null
  const box = plot(site.wall)
  const nodes: Point[] = [from, to]
  if (box) for (const m of [750, 2500]) nodes.push({ x: box.x0 - m, y: box.y0 - m }, { x: box.x1 + m, y: box.y0 - m }, { x: box.x1 + m, y: box.y1 + m }, { x: box.x0 - m, y: box.y1 + m })
  for (const o of others.flat()) for (let i = 0; i < 8; i++) nodes.push({ x: o.x + 1600 * Math.cos((i * Math.PI) / 4), y: o.y + 1600 * Math.sin((i * Math.PI) / 4) })
  // Being too near something at the start cannot be helped, and neither can a goal close to a wall.
  const room = (want: number, d: (p: Point) => number, i: number, j: number) => {
    let r = want
    for (const k of [i, j]) if (k < 2) r = Math.min(r, d(nodes[k]) - 1)
    return r
  }
  const open = (i: number, j: number) => {
    const p = nodes[i], q = nodes[j]
    if (box && boxDistance(box, p, q) < room(WALL_ROOM, a => boxDistance(box, a, a), i, j)) return false
    return others.every(([a, b]) => segmentDistance(p, q, a, b) >= room(ROBOT_ROOM, n => pointToSegment(n, a, b), i, j))
  }
  const cost = nodes.map((_, i) => (i ? Infinity : 0)), prev: number[] = [], done = new Set<number>()
  for (;;) {
    let i = -1
    for (let k = 0; k < nodes.length; k++) if (!done.has(k) && cost[k] < Infinity && (i < 0 || cost[k] < cost[i])) i = k
    if (i < 0) return null
    if (i === 1) break
    done.add(i)
    for (let k = 1; k < nodes.length; k++) {
      if (done.has(k)) continue
      // A stop to turn costs as much as driving a while.
      const c = cost[i] + Math.hypot(nodes[k].x - nodes[i].x, nodes[k].y - nodes[i].y) + 600
      if (c < cost[k] && open(i, k)) {
        cost[k] = c
        prev[k] = i
      }
    }
  }
  const path = [1]
  while (path[0] !== 0) path.unshift(prev[path[0]])
  return path.slice(1).map((k, n) => k === 1 ? to : {
    ...nodes[k], heading: (Math.atan2(nodes[k].y - nodes[path[n]].y, nodes[k].x - nodes[path[n]].x) * 180) / Math.PI,
  })
}

/** Somewhere clear of `path` that a robot at `from` can get to. */
export function wayOut(site: Site, from: Pose2, others: Claim[], path: Point[]): Pose2 | null {
  let best: Pose2 | null = null, far = Infinity
  for (const r of [1500, 2200, 3000, 4200]) for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8, p = { x: from.x + r * Math.cos(a), y: from.y + r * Math.sin(a), heading: from.heading }
    const box = plot(site.wall)
    if (pathDistance(p, path) < 1500 || near(p, others) || (box && boxDistance(box, p, p) < 740)) continue
    if (r < far && driveRoute(site, from, p, others)) {
      best = p
      far = r
    }
  }
  return best
}
