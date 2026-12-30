/** Blends two consecutive worlds, so 30 Hz ticks look smooth at any frame rate. */
import { wrap } from '../core/robot.ts'
import type { ArmJoints, Crane, Joint, Pose2, Pose3, Site } from '../core/site.ts'
import type { PanamaView } from './panama.ts'
import type { PetraView } from './petra.ts'
import type { PisaView } from './pisa.ts'

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const turn = (a: number, b: number, t: number) => a + wrap(b - a) * t

const pose2 = (a: Pose2, b: Pose2, t: number): Pose2 => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), heading: turn(a.heading, b.heading, t) })
export const pose3 = (a: Pose3, b: Pose3, t: number, out: Pose3) => {
  out.x = mix(a.x, b.x, t); out.y = mix(a.y, b.y, t); out.z = mix(a.z, b.z, t); out.yaw = turn(a.yaw, b.yaw, t)
  return out
}
const crane = (a: Crane, b: Crane, t: number) => {
  const j = (k: keyof ArmJoints) => mix((a.joints[k] as Joint).pos, b.joints[k].pos, t)
  return { joints: { lift: j('lift'), swing: j('swing'), elbow: j('elbow'), wrist: j('wrist') }, vibrating: b.vibrating }
}

export type MachinesView = { pisa: PisaView; petra: PetraView | null; panama: PanamaView | null }

export function machines(a: Site, b: Site, t: number): MachinesView {
  const p = a.pisa, q = b.pisa
  return {
    pisa: {
      pose: pose2(p.pose, q.pose, t),
      legs: mix(p.legs, q.legs, t),
      pnp: { ...crane(p.pnp, q.pnp, t), jaw: mix(p.pnp.jaw, q.pnp.jaw, t) },
      lns: { ...crane(p.lns, q.lns, t), mortar: mix(p.lns.mortar, q.lns.mortar, t), flow: q.lns.flow },
    },
    petra: b.petra && {
      pose: a.petra ? pose2(a.petra.pose, b.petra.pose, t) : b.petra.pose,
      bays: b.petra.bays,
      dispense: b.petra.dispense && {
        bay: b.petra.dispense.bay,
        progress: a.petra?.dispense?.bay === b.petra.dispense.bay && a.petra.dispense.progress < b.petra.dispense.progress
          ? mix(a.petra.dispense.progress, b.petra.dispense.progress, t) : b.petra.dispense.progress,
      },
    },
    panama: b.panama && {
      pose: a.panama ? pose2(a.panama.pose, b.panama.pose, t) : b.panama.pose,
      mortar: b.panama.mortar,
      paddle: a.panama ? turn(a.panama.paddle, b.panama.paddle, t) : b.panama.paddle,
      pouring: b.panama.pouring,
    },
  }
}
