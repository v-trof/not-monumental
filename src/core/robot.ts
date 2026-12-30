/**
 * Robot geometry and kinematics. All lengths are millimetres, all angles
 * degrees. Site frame: +X along the wall, +Y towards the wall, +Z up.
 * Machine frame: origin on the ground under the wagon's centre, +X forward.
 */
import type { Vec3, Pose2, Pose3, ArmId, ArmJoints } from './site.ts'

/** The wagon shared by Pisa, Petra and Panama. */
export const WAGON = {
  length: 1250,
  width: 700,
  /** Top of the deck above ground. */
  deckZ: 480,
  wheelRadius: 210,
  wheelWidth: 130,
  /** Front-to-back distance between axles. */
  wheelbase: 560,
  /** Side-to-side distance between wheel centres. */
  track: 640,
} as const

/** Both of Pisa's cranes share one topology: swing (mast), lift (carriage), elbow, wrist. */
export const ARM = {
  /** Mast top above the deck. */
  mastHeight: 2150,
  /** Mast axis -> elbow axis. */
  link1: 560,
  /** Elbow axis -> wrist axis. */
  link2: 600,
  /** Height of the arm links above ground when lift = 0. */
  planeZ0: 600,
} as const

export const ARMS: Record<ArmId, {
  /** Mast axis in the machine frame. */
  mast: { x: number; y: number }
  /** Tool centre point below the arm plane, on the wrist axis. */
  toolDrop: number
  /** Which way the elbow prefers to bulge, in the machine frame. */
  elbowSide: 1 | -1
}> = {
  /** Pick and place. TCP: bottom-centre of the held brick. */
  pnp: { mast: { x: 300, y: 0 }, toolDrop: 700, elbowSide: 1 },
  /** Lick and stick. TCP: the nozzle's opening. */
  lns: { mast: { x: -300, y: 0 }, toolDrop: 800, elbowSide: -1 },
}

export const JOINT_LIMITS: Record<keyof ArmJoints, { min: number; max: number; speed: number; accel: number }> = {
  lift: { min: 0, max: 1750, speed: 700, accel: 1800 },
  swing: { min: -270, max: 270, speed: 110, accel: 260 },
  elbow: { min: -160, max: 160, speed: 150, accel: 360 },
  wrist: { min: -360, max: 360, speed: 220, accel: 600 },
}

/** Hopper on the lick-and-stick crane. */
export const HOPPER = {
  /** Litres of mortar when full. */
  capacity: 12,
  /** Inlet above the nozzle (TCP). */
  inletAbove: 420,
  inletSize: 260,
} as const

/** Petra: eight brick bays, 128 bricks, and a tray at the front. */
export const PETRA = {
  bays: 8,
  perBay: 16,
  /** Where a dispensed brick rests (bottom-centre), in Petra's frame. It lies across the machine. */
  tray: { x: 740, y: 0, z: 600, yaw: 90 },
} as const

/** Panama: a mortar tub with a paddle and a chute at the front. */
export const PANAMA = {
  /** Litres. */
  capacity: 90,
  /** Lip of the chute, in Panama's frame. */
  chute: { x: 740, y: 0, z: 960 },
  /** Litres per second. */
  pourRate: 2.5,
} as const

const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

/** Wrap an angle to (-180, 180]. */
export const wrap = (a: number) => {
  const x = ((a % 360) + 360) % 360
  return x > 180 ? x - 360 : x
}

export const toSite = (m: Pose2, p: { x: number; y: number }) => {
  const c = Math.cos(rad(m.heading)), s = Math.sin(rad(m.heading))
  return { x: m.x + c * p.x - s * p.y, y: m.y + s * p.x + c * p.y }
}
export const toMachine = (m: Pose2, p: { x: number; y: number }) => {
  const c = Math.cos(rad(m.heading)), s = Math.sin(rad(m.heading))
  const dx = p.x - m.x, dy = p.y - m.y
  return { x: c * dx + s * dy, y: -s * dx + c * dy }
}

/** Forward kinematics: where an arm's joints are, in the site frame. */
export function fk(base: Pose2, arm: ArmId, j: ArmJoints): { mast: Vec3; elbow: Vec3; wrist: Vec3; tool: Pose3 } {
  const spec = ARMS[arm]
  const z = ARM.planeZ0 + j.lift
  const a1 = rad(j.swing), a2 = rad(j.swing + j.elbow)
  const e = { x: spec.mast.x + ARM.link1 * Math.cos(a1), y: spec.mast.y + ARM.link1 * Math.sin(a1) }
  const w = { x: e.x + ARM.link2 * Math.cos(a2), y: e.y + ARM.link2 * Math.sin(a2) }
  const wrist = { ...toSite(base, w), z }
  return {
    mast: { ...toSite(base, spec.mast), z },
    elbow: { ...toSite(base, e), z },
    wrist,
    tool: { x: wrist.x, y: wrist.y, z: z - spec.toolDrop, yaw: wrap(base.heading + j.swing + j.elbow + j.wrist) },
  }
}

export type IkResult = { ok: true; joints: ArmJoints } | { ok: false; reason: string }

/** Pick the turn of `a` that is within limits and nearest to `near`. */
const nearest = (a: number, near: number, lim: { min: number; max: number }) => {
  let best: number | undefined
  for (const k of [-720, -360, 0, 360, 720]) {
    const v = a + k
    if (v < lim.min - 1e-6 || v > lim.max + 1e-6) continue
    if (best === undefined || Math.abs(v - near) < Math.abs(best - near)) best = v
  }
  return best
}

/**
 * Every way for an arm to put its tool at `target` (site frame). Bricks and
 * nozzles look the same turned by 180 degrees, so `symmetric` lets the wrist
 * take the shorter way round.
 */
export function postures(base: Pose2, arm: ArmId, target: Pose3, from: ArmJoints, opts: { symmetric?: boolean } = {}): ArmJoints[] | string {
  const spec = ARMS[arm]
  const lift = target.z + spec.toolDrop - ARM.planeZ0
  if (lift < JOINT_LIMITS.lift.min - 0.5 || lift > JOINT_LIMITS.lift.max + 0.5)
    return `${arm} cannot reach height ${Math.round(target.z)} mm (lift would be ${Math.round(lift)})`
  const p = toMachine(base, target)
  const dx = p.x - spec.mast.x, dy = p.y - spec.mast.y
  const d = Math.hypot(dx, dy)
  const { link1: l1, link2: l2 } = ARM
  const c2 = (d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2)
  if (c2 > 1 + 1e-9) return `${arm} cannot reach that far (${Math.round(d)} mm, reach is ${l1 + l2})`
  if (c2 < Math.cos(rad(JOINT_LIMITS.elbow.max))) return `${arm} cannot reach that close to its mast (${Math.round(d)} mm)`
  const q = Math.acos(Math.min(1, Math.max(-1, c2)))
  const out: ArmJoints[] = []
  for (const s of [1, -1]) {
    const e = s * q, elbow = deg(e)
    const a = deg(Math.atan2(dy, dx) - Math.atan2(l2 * Math.sin(e), l1 + l2 * Math.cos(e)))
    for (const swing of [a - 360, a, a + 360]) {
      if (swing < JOINT_LIMITS.swing.min - 1e-6 || swing > JOINT_LIMITS.swing.max + 1e-6) continue
      const need = target.yaw - base.heading - swing - elbow
      const wrist = (opts.symmetric === false ? [need] : [need, need + 180])
        .map(v => nearest(v, from.wrist, JOINT_LIMITS.wrist))
        .filter(v => v !== undefined)
        .sort((x, y) => Math.abs(x - from.wrist) - Math.abs(y - from.wrist))[0]
      if (wrist !== undefined) out.push({ lift: Math.max(0, lift), swing, elbow, wrist })
    }
  }
  return out.length ? out : `${arm} has no joint solution within limits`
}

/** Inverse kinematics: the posture nearest to `from` that puts the tool at `target`. */
export function ik(base: Pose2, arm: ArmId, target: Pose3, from: ArmJoints, opts: { symmetric?: boolean; keepElbow?: boolean } = {}): IkResult {
  const all = postures(base, arm, target, from, opts)
  if (typeof all === 'string') return { ok: false, reason: all }
  let best: { cost: number; joints: ArmJoints } | undefined
  for (const j of all) {
    if (opts.keepElbow && Math.abs(from.elbow) > 1 && Math.sign(from.elbow) !== Math.sign(j.elbow)) continue
    // Keep elbows away from the other crane's mast.
    const outwards = ARM.link1 * Math.cos(rad(j.swing)) * ARMS[arm].elbowSide
    const cost = Math.abs(j.swing - from.swing) + Math.abs(j.elbow - from.elbow) * 0.5 - outwards * 0.4
    if (!best || cost < best.cost) best = { cost, joints: j }
  }
  return best ? { ok: true, joints: best.joints } : { ok: false, reason: `${arm} has no joint solution within limits` }
}

// --- How joints move --------------------------------------------------------

/** Length of a simulation step, seconds. */
export const TICK = 1 / 30

/** Speed for the next tick, so that motion ramps up and stops in time. */
export const ramp = (v: number, left: number, max: number, accel: number, dt: number) =>
  Math.min(v + accel * dt, max, Math.sqrt(2 * accel * Math.max(0, left)) + 1)

/** Move a joint towards its target for one tick. True once it is there. */
export function driveJoint(j: { pos: number; vel: number; target: number }, name: keyof ArmJoints, speed: number | undefined, dt: number): boolean {
  const lim = JOINT_LIMITS[name]
  const left = j.target - j.pos
  const arrive = () => {
    j.pos = j.target
    j.vel = 0
    return true
  }
  if (Math.abs(left) < 1e-3) return arrive()
  const dir = Math.sign(left)
  const v = ramp(Math.max(0, j.vel * dir), Math.abs(left), Math.min(lim.speed, speed ?? lim.speed), lim.accel, dt)
  if (v * dt >= Math.abs(left)) return arrive()
  j.vel = v * dir
  j.pos += j.vel * dt
  return false
}

/** Speeds at which joints travel together and arrive at about the same time. Joints already there are left out. */
export function togetherSpeeds(from: ArmJoints, to: Partial<ArmJoints>): { joint: keyof ArmJoints; to: number; speed: number }[] {
  const moves = (Object.keys(to) as (keyof ArmJoints)[]).map(joint => ({ joint, to: to[joint]!, by: Math.abs(to[joint]! - from[joint]) })).filter(m => m.by > 0.01)
  const slowest = Math.max(...moves.map(m => m.by / JOINT_LIMITS[m.joint].speed), 0.2)
  return moves.map(m => ({ joint: m.joint, to: m.to, speed: Math.max(m.by / slowest, 5) }))
}
