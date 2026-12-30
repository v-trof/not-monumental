/**
 * The site: the digital twin a plan reads, and the commands it can send.
 * Millimetres, degrees and litres throughout. +X runs along the wall, +Y
 * points from the robots to the front wall, +Z is up.
 */
import type { Plan } from './plan.ts'
import { rect, overlap } from './geometry.ts'
import { ARM, HOPPER, PANAMA, PETRA, fk } from './robot.ts'

export * from './robot.ts'
export { armRoute, canWorkAt, driveRoute, pathDistance, wayOut, type Claim } from './route.ts'
export { selfTouch, type Touch } from './clearance.ts'

export type Vec3 = { x: number; y: number; z: number }
/** Position on the ground plus heading, counter-clockwise from +X. */
export type Pose2 = { x: number; y: number; heading: number }
/** For bricks and grippers this is the bottom-centre of the brick. */
export type Pose3 = { x: number; y: number; z: number; yaw: number }
/** length along the brick's own X, width along Y, height along Z. */
export type Size = { l: number; w: number; h: number }

export type ArmId = 'pnp' | 'lns'
export type MachineId = 'wagon' | ArmId | 'petra' | 'panama'
export type JointId = 'lift' | 'swing' | 'elbow' | 'wrist'
export type ArmJoints = Record<JointId, number>
export type Joint = { pos: number; vel: number; target: number }

/** Pisa's pick-and-place crane. */
export const pnp = 'pnp' as const
/** Pisa's lick-and-stick crane. */
export const lns = 'lns' as const
export const wagon = 'wagon' as const
export const petra = 'petra' as const
export const panama = 'panama' as const

// --- Design: what we want -------------------------------------------------

export type BrickColor = 'red' | 'dark' | 'buff'

/** One brick position in the wall design. */
export type Slot = {
  /** Stable id such as `front-c03-b05`: course 3, brick 5 of the front wall. */
  id: string
  /** Id of the wall segment it belongs to. */
  segment: string
  course: number
  index: number
  pose: Pose3
  size: Size
  color: BrickColor
}

/** One straight piece of wall. Robots work from its right-hand side, seen from `from` to `to`. */
export type Segment = {
  id: string
  from: { x: number; y: number }
  to: { x: number; y: number }
  /** Direction from `from` to `to`, degrees. */
  heading: number
  /** Top of the wall, mm, without a gable. */
  height: number
  courses: number
}
/** The design: everything there is to build. `slots` is in build order. */
export type Wall = { joint: number; brick: Size; segments: Segment[]; slots: Slot[] }

// --- World: what is there -------------------------------------------------

export type Brick = {
  id: string
  pose: Pose3
  size: Size
  color: BrickColor
  /** Which machine holds it, if any. */
  heldBy: 'pnp' | 'petra' | null
  vel: Vec3
  /** Settled: skipped by physics until something disturbs it. */
  asleep: boolean
}

/** A lump of mortar. It is squashed and spreads when a brick is pressed on it. */
export type Mortar = {
  id: string
  pose: Pose3
  size: Size
  /** Litres. Conserved: when `size.h` shrinks, the footprint grows. */
  volume: number
  /** Set once a brick has been bedded into it. */
  bedded: boolean
}

export type Crane = {
  joints: Record<JointId, Joint>
  /** The end effector's vibration motor. Mortar only flows while it runs. */
  vibrating: boolean
}
export type Gripper = Crane & {
  /** Jaw opening, mm. */
  jaw: number
  /** Id of the brick in the jaws. */
  holding: string | null
}
export type Hopper = Crane & {
  /** Litres of mortar left. */
  mortar: number
  /** Litres per second leaving the nozzle right now. */
  flow: number
}

export type Pisa = {
  pose: Pose2
  /** Levelling legs: 0 up, 1 planted. The wagon only drives with legs up; gripping, laying mortar and straight lines need them planted. */
  legs: number
  speed: number
  /** Where it is driving to right now. */
  driving: Pose2 | null
  pnp: Gripper
  lns: Hopper
}
/** A stack of bricks in Petra. `half` bays hold half bricks for the ends of courses. */
export type Bay = { color: BrickColor; count: number; half?: boolean }
export type Petra = {
  pose: Pose2
  speed: number
  /** Where it is driving to right now. */
  driving: Pose2 | null
  bays: Bay[]
  /** Id of the brick waiting on the tray. */
  tray: string | null
  /** 0..1 progress of the dispenser, and the bay it is serving. */
  dispense: { bay: number; progress: number } | null
}
export type Panama = {
  pose: Pose2
  speed: number
  /** Where it is driving to right now. */
  driving: Pose2 | null
  /** Litres in the tub. */
  mortar: number
  /** Paddle angle. */
  paddle: number
  pouring: boolean
}

/** The supply yard: where Petra stops for bricks and Panama for mortar. */
export type Yard = { bricks: Pose2; mortar: Pose2 }

/** The digital twin. Plans get a read-only snapshot of it in `dyn`. */
export type Site = {
  /** Seconds since the site was set up. */
  time: number
  wall: Wall
  bricks: Record<string, Brick>
  mortar: Record<string, Mortar>
  pisa: Pisa
  petra: Petra | null
  panama: Panama | null
  /** Where Petra and Panama are filled up again. */
  yard: Yard | null
  /** Your own notes; write them with `update`. */
  notes: Record<string, string | number | boolean>
  /** Counter for new ids. */
  nextId: number
}

// --- Commands: what plans can do ------------------------------------------

export type Cmd =
  /** Move one joint and wait until it arrives. */
  | { type: 'actuate'; machine: ArmId; joint: JointId; to: number; speed?: number }
  /** Set a joint target and return at once. */
  | { type: 'setpoint'; machine: ArmId; joint: JointId; to: number }
  /** Move the tool in a straight line, in the site frame. */
  | { type: 'line'; machine: ArmId; to: Pose3; speed: number }
  /** Close the gripper on the brick between its jaws. */
  | { type: 'grip'; machine: 'pnp' }
  /** Open the gripper. */
  | { type: 'release'; machine: 'pnp' }
  | { type: 'vibrate'; machine: ArmId; on: boolean }
  /** Drive a straight bead of mortar out of the nozzle, `volume` litres from here to `to`. */
  | { type: 'extrude'; machine: 'lns'; to: Pose3; volume: number; speed: number }
  /** Drive to a pose. */
  | { type: 'drive'; machine: 'wagon' | 'petra' | 'panama'; to: Pose2; speed?: number }
  /** Plant or lift the levelling legs. */
  | { type: 'legs'; machine: 'wagon'; down: boolean }
  /** Fetch a brick from a bay to the tray. */
  | { type: 'dispense'; machine: 'petra'; bay: number }
  /** Pour mortar into the hopper under the chute. */
  | { type: 'pour'; machine: 'panama'; litres: number }
  /** Fill up at the yard: all of Petra's bays, or Panama's tub. */
  | { type: 'restock'; machine: 'petra' | 'panama' }
  /** Write to the command log. */
  | { type: 'say'; machine: 'wagon'; text: string }

/** Constructors for every command. Pass the result to `cmd` / `Plan.cmd`. */
export const Cmd = {
  /** Move one joint and wait until it arrives. */
  actuate: (machine: ArmId, joint: JointId, to: number, speed?: number): Cmd => ({ type: 'actuate', machine, joint, to, speed }),
  /** Set a joint target and return at once. */
  setpoint: (machine: ArmId, joint: JointId, to: number): Cmd => ({ type: 'setpoint', machine, joint, to }),
  /** Move the tool in a straight line at `speed` mm/s. */
  line: (machine: ArmId, to: Pose3, speed = 250): Cmd => ({ type: 'line', machine, to, speed }),
  /** Close the gripper. Fails if there is no brick between the jaws. */
  grip: (): Cmd => ({ type: 'grip', machine: 'pnp' }),
  /** Open the gripper. */
  release: (): Cmd => ({ type: 'release', machine: 'pnp' }),
  /** Switch an end effector's vibration motor. */
  vibrate: (machine: ArmId, on: boolean): Cmd => ({ type: 'vibrate', machine, on }),
  /** Lay `volume` litres of mortar from the nozzle's position to `to`. Needs vibration. */
  extrude: (to: Pose3, volume: number, speed = 160): Cmd => ({ type: 'extrude', machine: 'lns', to, volume, speed }),
  /** Drive to a pose. Pisa needs its legs up. */
  drive: (machine: 'wagon' | 'petra' | 'panama', to: Pose2, speed?: number): Cmd => ({ type: 'drive', machine, to, speed }),
  /** Plant (`true`) or lift (`false`) Pisa's levelling legs. */
  legs: (down: boolean): Cmd => ({ type: 'legs', machine: 'wagon', down }),
  /** Have Petra put a brick from `bay` on its tray. */
  dispense: (bay: number): Cmd => ({ type: 'dispense', machine: 'petra', bay }),
  /** Have Panama pour into the hopper. */
  pour: (litres: number): Cmd => ({ type: 'pour', machine: 'panama', litres }),
  /** Fill Petra or Panama up again. It has to stand at its place in the yard. */
  restock: (machine: 'petra' | 'panama'): Cmd => ({ type: 'restock', machine }),
  /** Write a line to the command log. */
  say: (text: string): Cmd => ({ type: 'say', machine: 'wagon', text }),
}

/** A plan for this site. */
export type SitePlan<R = void> = Plan<Site, Cmd, R>

const n = (v: number) => String(Math.round(v * 10) / 10)
/** The command as the robot's console would show it. */
export function cmdText(c: Cmd): string {
  switch (c.type) {
    case 'actuate': return `actuate "${c.joint}" ${n(c.to)}`
    case 'setpoint': return `setpoint "${c.joint}" ${n(c.to)}`
    case 'line': return `line ${n(c.to.x)} ${n(c.to.y)} ${n(c.to.z)} yaw ${n(c.to.yaw)}`
    case 'grip': return 'grip'
    case 'release': return 'release'
    case 'vibrate': return `vibrate ${c.on ? 'on' : 'off'}`
    case 'extrude': return `extrude ${n(c.volume * 1000)} ml to ${n(c.to.x)} ${n(c.to.y)} ${n(c.to.z)}`
    case 'drive': return `drive ${n(c.to.x)} ${n(c.to.y)} heading ${n(c.to.heading)}`
    case 'legs': return `legs ${c.down ? 'down' : 'up'}`
    case 'dispense': return `dispense bay ${c.bay}`
    case 'pour': return `pour ${n(c.litres)} l`
    case 'restock': return 'restock'
    case 'say': return `say "${c.text}"`
  }
}

// --- Setting up a site ----------------------------------------------------

/** Waalformaat, the common Dutch brick. */
export const WAAL: Size = { l: 210, w: 100, h: 50 }

export type Opening = {
  /** Left side of the gap, seen from the robots, mm from the start of the wall. */
  at: number
  width: number
  /** Height of the wall under it. Default 0: a doorway. There are no lintels, so a gap goes up to the top. */
  sill?: number
}

export type SegmentOptions = {
  /** Name of the wall, the first part of its slots' ids. Default `wall`. */
  id?: string
  /** The wall runs along the line between these points. The robots stay on the right of it. */
  from: { x: number; y: number }
  to: { x: number; y: number }
  /** Target height, mm. Rounded to whole courses. */
  height: number
  /** Ends that interlock with another wall there. Their points are where the two walls' centre lines meet. Default none. */
  corners?: 'none' | 'start' | 'end' | 'both'
  openings?: Opening[]
  /** Carry on above `height` with a stepped gable. */
  gable?: boolean
  /** Colour of each brick. Default all red. */
  color?: (brick: { course: number; index: number; half: boolean }) => BrickColor
}

/** Joint thickness. With it, half a brick plus a joint is as wide as a wall plus a joint, so corners interlock. */
const JOINT = 10
/** One course: a brick and a joint. */
export const COURSE = WAAL.h + JOINT
const HALF: Size = { ...WAAL, l: (WAAL.l - JOINT) / 2 }
const round = (v: number) => Math.round(v * 1e6) / 1e6

/** A straight wall in stretcher bond: every course shifted by half a brick. */
export function wallSegment(o: SegmentOptions): Segment & { slots: Slot[] } {
  const id = o.id ?? 'wall', corners = o.corners ?? 'none'
  const cell = HALF.l + JOINT, distance = Math.hypot(o.to.x - o.from.x, o.to.y - o.from.y)
  const n = Math.max(1, Math.round(distance / (2 * cell)))
  if (corners !== 'none' && Math.abs(distance - n * 2 * cell) > 1)
    throw new Error(`${id}: a wall with corners has to be a multiple of ${2 * cell} mm long, not ${Math.round(distance)}`)
  if (o.gable && o.openings?.length) throw new Error(`${id}: a wall with a gable cannot have openings, as there are no lintels`)
  const heading = round((Math.atan2(o.to.y - o.from.y, o.to.x - o.from.x) * 180) / Math.PI)
  const c = Math.cos((heading * Math.PI) / 180), s = Math.sin((heading * Math.PI) / 180)
  const courses = Math.max(1, Math.round(o.height / COURSE))
  // The wall is a row of half-brick cells. At a corner the two walls take turns to run through.
  const start = corners === 'none' ? 0 : -WAAL.w / 2
  const starts = corners === 'start' || corners === 'both', ends = corners === 'end' || corners === 'both'
  const row = (k: number): [number, number] => {
    if (k >= courses) {
      const [a, b] = row(courses - 1), up = k - courses + 1
      return [a + up, b - up]
    }
    return [starts && k % 2 ? 1 : 0, 2 * n - 1 + (ends && k % 2 ? 1 : 0)]
  }
  const gaps = (o.openings ?? []).map(g => {
    const from = Math.round((g.at - start) / cell)
    return { from, to: from + Math.max(1, Math.round(g.width / cell)) - 1, sill: Math.round((g.sill ?? 0) / COURSE) }
  })
  const slots: Slot[] = []
  for (let k = 0; k < courses || o.gable; k++) {
    const [first, last] = row(k)
    if (last <= first) break
    const free = (i: number) => i <= last && !gaps.some(g => k >= g.sill && i >= g.from && i <= g.to)
    for (let i = first, index = 0; i <= last; i++) {
      if (!free(i)) continue
      const half = i % 2 !== k % 2 || !free(i + 1), size = half ? HALF : WAAL
      const along = start + i * cell + size.l / 2
      slots.push({
        id: `${id}-c${String(k + 1).padStart(2, '0')}-b${String(index + 1).padStart(2, '0')}`,
        segment: id, course: k, index,
        pose: { x: round(o.from.x + c * along), y: round(o.from.y + s * along), z: JOINT + k * COURSE, yaw: heading },
        size, color: o.color?.({ course: k, index, half }) ?? 'red',
      })
      index++
      if (!half) i++
    }
  }
  return { id, from: o.from, to: o.to, heading, height: courses * COURSE, courses, slots }
}

/**
 * Put segments together. Up to the lowest target height they rise together,
 * course by course, because corners hold each other up. What is higher, such
 * as a gable, is finished one segment at a time.
 */
export function joinSegments(segments: (Segment & { slots: Slot[] })[]): Wall {
  const ids = new Set(segments.map(s => s.id))
  if (ids.size < segments.length) throw new Error('Every wall segment needs its own `id`')
  const together = Math.min(...segments.map(s => s.courses))
  const slots = segments.flatMap((g, i) => g.slots.map(s => ({ s, i })))
  const rank = ({ s, i }: { s: Slot; i: number }) => (s.course < together ? [s.course, i, 0, s.index] : [together, i, s.course, s.index])
  slots.sort((a, b) => {
    const p = rank(a), q = rank(b), k = p.findIndex((v, n) => v !== q[n])
    return k < 0 ? 0 : p[k] - q[k]
  })
  return { joint: JOINT, brick: WAAL, segments: segments.map(({ slots: _, ...g }) => g), slots: slots.map(x => x.s) }
}

export type SiteOptions = {
  /** What to build: one wall segment, or several that make a building. */
  walls: (Segment & { slots: Slot[] })[]
  /** Where Pisa starts. */
  pisa?: Pose2
  /** Litres of mortar in Pisa's hopper. Default full. */
  hopper?: number
  /** Stacks of loose bricks on the ground. */
  depots?: { at: { x: number; y: number }; bricks: number; half?: boolean; color?: BrickColor; perLayer?: number }[]
  /** Bring Petra, the brick robot. */
  petra?: { pose: Pose2; bays?: Bay[] }
  /** Bring Panama, the mortar robot. */
  panama?: { pose: Pose2; mortar?: number }
  /** Where the two of them can fill up again. */
  yard?: Yard
}

const joint = (pos: number): Joint => ({ pos, vel: 0, target: pos })
const crane = (lift: number, swing: number, elbow: number, wrist: number) => ({
  joints: { lift: joint(lift), swing: joint(swing), elbow: joint(elbow), wrist: joint(wrist) },
  vibrating: false,
})

/** Cranes folded, tools beside the wagon on the side away from the wall: how Pisa drives. */
export const FOLDED: Record<ArmId, { swing: number; elbow: number }> = {
  pnp: { swing: -14, elbow: -124 },
  lns: { swing: 200, elbow: 116 },
}

/** The starting state of a site. A plan file can export one as `site`. */
export function defineSite(o: SiteOptions): Site {
  const wall = joinSegments(o.walls)
  const bricks: Record<string, Brick> = {}
  let nextId = 1
  const id = (p: string) => `${p}-${String(nextId++).padStart(3, '0')}`
  for (const d of o.depots ?? []) {
    const size: Size = d.half ? HALF : WAAL
    const per = d.perLayer ?? 4
    // Bricks lie along the lane, with room between rows for the jaws.
    for (let i = 0; i < d.bricks; i++) {
      const k = id('brick')
      const layer = Math.floor(i / per), row = i % per
      bricks[k] = {
        id: k, size, color: d.color ?? 'red', heldBy: null, vel: { x: 0, y: 0, z: 0 }, asleep: true,
        pose: { x: d.at.x, y: d.at.y - row * (size.w + 45), z: layer * size.h, yaw: 0 },
      }
    }
  }
  return {
    time: 0, wall, bricks, mortar: {}, notes: {}, nextId,
    pisa: {
      pose: o.pisa ?? { x: 500, y: -800, heading: 0 }, legs: 0, speed: 0, driving: null,
      pnp: { ...crane(900, FOLDED.pnp.swing, FOLDED.pnp.elbow, 0), jaw: 130, holding: null },
      lns: { ...crane(900, FOLDED.lns.swing, FOLDED.lns.elbow, 0), mortar: Math.min(HOPPER.capacity, o.hopper ?? HOPPER.capacity), flow: 0 },
    },
    petra: o.petra ? {
      pose: o.petra.pose, speed: 0, driving: null, tray: null, dispense: null,
      bays: o.petra.bays ?? Array.from({ length: PETRA.bays }, () => ({ color: 'red' as const, count: PETRA.perBay })),
    } : null,
    panama: o.panama ? { pose: o.panama.pose, speed: 0, driving: null, mortar: o.panama.mortar ?? PANAMA.capacity, paddle: 0, pouring: false } : null,
    yard: o.yard ?? null,
  }
}

// --- Questions about the site ---------------------------------------------

/** How far a brick may be from its slot and still count as placed. */
export const TOLERANCE = { xy: 6, z: 6, yaw: 3 } as const

const angleOff = (a: number, b: number) => {
  const d = Math.abs((((a - b) % 180) + 180) % 180)
  return Math.min(d, 180 - d)
}

/** Bricks by the patch of ground they are on, so that asking about a slot does not take looking at them all. */
const patches = new WeakMap<Site['bricks'], Map<number, Brick[]>>()
const PATCH = 250
const patch = (x: number, y: number) => Math.floor(x / PATCH) * 100_003 + Math.floor(y / PATCH)
function bricksAt(site: Site, x: number, y: number): Brick[] {
  let map = patches.get(site.bricks)
  if (!map) {
    map = new Map()
    for (const k in site.bricks) {
      const b = site.bricks[k], p = patch(b.pose.x, b.pose.y), list = map.get(p)
      if (list) list.push(b)
      else map.set(p, [b])
    }
    patches.set(site.bricks, map)
  }
  return map.get(patch(x, y)) ?? []
}

/** The brick that sits in a slot, if one does: in tolerance, right size and colour, at rest and let go of. */
export function brickIn(site: Site, slot: Slot): Brick | undefined {
  const { x, y } = slot.pose, t = TOLERANCE.xy
  const fits = (b: Brick) =>
    !b.heldBy && b.asleep && Math.abs(b.pose.x - x) <= t && Math.abs(b.pose.y - y) <= t &&
    Math.abs(b.pose.z - slot.pose.z) <= TOLERANCE.z && angleOff(b.pose.yaw, slot.pose.yaw) <= TOLERANCE.yaw &&
    Math.abs(b.size.l - slot.size.l) <= 1 && b.color === slot.color
  let last: number | undefined
  for (const dx of [-t, t]) for (const dy of [-t, t]) {
    const p = patch(x + dx, y + dy)
    if (p === last) continue
    last = p
    const hit = bricksAt(site, x + dx, y + dy).find(fits)
    if (hit) return hit
  }
}

/** Is this slot built? Answered from the world, not from memory, so plans can resume. */
export const isPlaced = (site: Site, slot: Slot) => brickIn(site, slot) !== undefined

/** The first slot, in build order, that has no brick. */
export const nextSlot = (site: Site): Slot | undefined => site.wall.slots.find(s => !isPlaced(site, s))

/** Every slot has its brick. */
export const isFinished = (site: Site) => nextSlot(site) === undefined

/** Joint positions of a crane. */
export const jointsOf = (site: Site, arm: ArmId): ArmJoints => {
  const j = site.pisa[arm].joints
  return { lift: j.lift.pos, swing: j.swing.pos, elbow: j.elbow.pos, wrist: j.wrist.pos }
}

/** Where a crane's tool is, in the site frame. */
export const toolPose = (site: Site, arm: ArmId): Pose3 => fk(site.pisa.pose, arm, jointsOf(site, arm)).tool

/** Distance along the ground from a crane's mast to a point. */
export const mastDistance = (site: Site, arm: ArmId, p: { x: number; y: number }) => {
  const m = fk(site.pisa.pose, arm, jointsOf(site, arm)).mast
  return Math.hypot(p.x - m.x, p.y - m.y)
}
/** Furthest a crane can reach from its mast. */
export const MAX_REACH = ARM.link1 + ARM.link2


/** A pose moved along its own axes: `along` its length, `across` to its left, and `up`. */
export const offset = <P extends { x: number; y: number }>(p: P & ({ yaw: number } | { heading: number }), along: number, across = 0, up = 0): P => {
  const a = (('yaw' in p ? p.yaw : p.heading) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  const q = { ...p, x: p.x + c * along - s * across, y: p.y + s * along + c * across } as P & { z?: number }
  if (q.z !== undefined) q.z += up
  return q
}

/** Do two bricks, or a brick and a slot, take up the same space, give or take a graze? */
export const clash = (a: { pose: Pose3; size: Size }, b: { pose: Pose3; size: Size }) =>
  Math.min(a.pose.z + a.size.h, b.pose.z + b.size.h) - Math.max(a.pose.z, b.pose.z) > 3 && (overlap(rect(a), rect(b))?.depth ?? 0) > 3
