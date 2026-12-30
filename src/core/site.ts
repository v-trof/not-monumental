/**
 * The site: the digital twin a plan reads, and the commands it can send.
 * Millimetres, degrees and litres throughout. +X runs along the wall, +Y
 * points from the robots to the wall, +Z is up.
 */
import type { Plan } from './plan.ts'
import { ARM, HOPPER, PANAMA, PETRA, fk } from './robot.ts'

export * from './robot.ts'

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
  /** Stable id such as `c03-b05`: course 3, brick 5. */
  id: string
  course: number
  index: number
  pose: Pose3
  size: Size
  color: BrickColor
}

/** The design of a wall. `slots` is in build order. */
export type Wall = { bond: string; joint: number; brick: Size; slots: Slot[] }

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
  pnp: Gripper
  lns: Hopper
}
/** A stack of bricks in Petra. `half` bays hold half bricks for the ends of courses. */
export type Bay = { color: BrickColor; count: number; half?: boolean }
export type Petra = {
  pose: Pose2
  speed: number
  bays: Bay[]
  /** Id of the brick waiting on the tray. */
  tray: string | null
  /** 0..1 progress of the dispenser, and the bay it is serving. */
  dispense: { bay: number; progress: number } | null
}
export type Panama = {
  pose: Pose2
  speed: number
  /** Litres in the tub. */
  mortar: number
  /** Paddle angle. */
  paddle: number
  pouring: boolean
}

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
    case 'say': return `say "${c.text}"`
  }
}

// --- Setting up a site ----------------------------------------------------

/** Waalformaat, the common Dutch brick. */
export const WAAL: Size = { l: 210, w: 100, h: 50 }

export type WallOptions = {
  /** Wall length, mm. Rounded to whole half-bricks. */
  length: number
  courses: number
  /** Left end of the wall. Default 0, 0. */
  origin?: { x: number; y: number }
  /** Joint thickness, mm. Default 10. */
  joint?: number
  /** Colour of each brick. Default all red. */
  color?: (course: number, index: number, x: number) => BrickColor
  /** Leave a brick out, for example to make a window. */
  skip?: (x: number, z: number) => boolean
}

/** A wall in stretcher bond: every course shifted by half a brick, with half bricks at the ends. */
export function stretcherBond(o: WallOptions): Wall {
  const { l, w, h } = WAAL
  const joint = o.joint ?? 10
  const pitch = l + joint
  const half: Size = { l: (l - joint) / 2, w, h }
  const count = Math.max(1, Math.round(o.length / pitch))
  const ox = o.origin?.x ?? 0, oy = o.origin?.y ?? 0
  const slots: Slot[] = []
  for (let c = 0; c < o.courses; c++) {
    const z = joint + c * (h + joint)
    const row: { x: number; size: Size }[] = []
    if (c % 2 === 0) for (let i = 0; i < count; i++) row.push({ x: i * pitch + l / 2, size: WAAL })
    else {
      row.push({ x: half.l / 2, size: half })
      for (let i = 0; i < count - 1; i++) row.push({ x: half.l + joint + i * pitch + l / 2, size: WAAL })
      row.push({ x: count * pitch - joint - half.l / 2, size: half })
    }
    row.forEach((b, i) => {
      if (o.skip?.(b.x, z)) return
      slots.push({
        id: `c${String(c + 1).padStart(2, '0')}-b${String(i + 1).padStart(2, '0')}`,
        course: c, index: i,
        pose: { x: ox + b.x, y: oy, z, yaw: 0 },
        size: b.size,
        color: o.color?.(c, i, b.x) ?? 'red',
      })
    })
  }
  return { bond: 'stretcher', joint, brick: WAAL, slots }
}

export type SiteOptions = {
  wall: Wall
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
}

const joint = (pos: number): Joint => ({ pos, vel: 0, target: pos })
const crane = (lift: number, swing: number, elbow: number, wrist: number) => ({
  joints: { lift: joint(lift), swing: joint(swing), elbow: joint(elbow), wrist: joint(wrist) },
  vibrating: false,
})

/** The starting state of a site. A plan file can export one as `site`. */
export function defineSite(o: SiteOptions): Site {
  const bricks: Record<string, Brick> = {}
  let nextId = 1
  const id = (p: string) => `${p}-${String(nextId++).padStart(3, '0')}`
  for (const d of o.depots ?? []) {
    const size: Size = d.half ? { ...o.wall.brick, l: (o.wall.brick.l - o.wall.joint) / 2 } : o.wall.brick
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
    time: 0, wall: o.wall, bricks, mortar: {}, notes: {}, nextId,
    pisa: {
      pose: o.pisa ?? { x: 500, y: -800, heading: 0 }, legs: 0, speed: 0,
      pnp: { ...crane(900, -40, 100, 0), jaw: 130, holding: null },
      lns: { ...crane(900, -140, -100, 0), mortar: Math.min(HOPPER.capacity, o.hopper ?? HOPPER.capacity), flow: 0 },
    },
    petra: o.petra ? {
      pose: o.petra.pose, speed: 0, tray: null, dispense: null,
      bays: o.petra.bays ?? Array.from({ length: PETRA.bays }, () => ({ color: 'red' as const, count: PETRA.perBay })),
    } : null,
    panama: o.panama ? { pose: o.panama.pose, speed: 0, mortar: o.panama.mortar ?? PANAMA.capacity, paddle: 0, pouring: false } : null,
  }
}

// --- Questions about the site ---------------------------------------------

/** How far a brick may be from its slot and still count as placed. */
export const TOLERANCE = { xy: 6, z: 6, yaw: 3 } as const

const angleOff = (a: number, b: number) => {
  const d = Math.abs((((a - b) % 180) + 180) % 180)
  return Math.min(d, 180 - d)
}

/** The brick that sits in a slot, if one does: in tolerance, right size and colour, at rest and let go of. */
export function brickIn(site: Site, slot: Slot): Brick | undefined {
  for (const k in site.bricks) {
    const b = site.bricks[k]
    if (b.heldBy || !b.asleep) continue
    if (Math.abs(b.pose.x - slot.pose.x) > TOLERANCE.xy || Math.abs(b.pose.y - slot.pose.y) > TOLERANCE.xy) continue
    if (Math.abs(b.pose.z - slot.pose.z) > TOLERANCE.z || angleOff(b.pose.yaw, slot.pose.yaw) > TOLERANCE.yaw) continue
    if (Math.abs(b.size.l - slot.size.l) > 1 || b.color !== slot.color) continue
    return b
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

