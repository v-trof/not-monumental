/**
 * Does Pisa touch itself? Its cranes are modelled as upright shapes in the
 * machine frame: links are thick segments, tools and masts are cylinders, the
 * wagon is a box. Tools are as wide as they are at any wrist angle.
 */
import { segmentDistance, type Point } from './geometry.ts'
import { ARM, ARMS, WAGON } from './robot.ts'
import type { ArmId, ArmJoints } from './site.ts'

const rad = Math.PI / 180

/** Half thickness of each part, and its height relative to the arm plane. */
const LINK1 = { r: 78, from: 85, to: 290 }
const LINK2 = { r: 82, from: -97, to: 92 }
const TOOL: Record<ArmId, { r: number; to: number }> = { pnp: { r: 132, to: -92 }, lns: { r: 214, to: -92 } }
const MAST = { r: 118, from: WAGON.deckZ, to: WAGON.deckZ + ARM.mastHeight }
const DECK = { x: WAGON.length / 2, y: WAGON.width / 2, to: 500 }
const LEGS = { x: 687, y: 285, r: 50, to: 700 }

type Part = { name: string; a: Point; b: Point; r: number; from: number; to: number }

function parts(arm: ArmId, j: ArmJoints): { upper: Part; fore: Part; tool: Part } {
  const { mast, toolDrop } = ARMS[arm], z = ARM.planeZ0 + j.lift
  const a1 = j.swing * rad, a2 = (j.swing + j.elbow) * rad
  const e = { x: mast.x + ARM.link1 * Math.cos(a1), y: mast.y + ARM.link1 * Math.sin(a1) }
  const w = { x: e.x + ARM.link2 * Math.cos(a2), y: e.y + ARM.link2 * Math.sin(a2) }
  return {
    upper: { name: `${arm}'s upper arm`, a: mast, b: e, r: LINK1.r, from: z + LINK1.from, to: z + LINK1.to },
    fore: { name: `${arm}'s forearm`, a: e, b: w, r: LINK2.r, from: z + LINK2.from, to: z + LINK2.to },
    tool: { name: arm === 'pnp' ? 'the gripper' : 'the hopper', a: w, b: w, r: TOOL[arm].r, from: z - toolDrop, to: z + TOOL[arm].to },
  }
}

const mastOf = (arm: ArmId): Part => ({ name: `${arm}'s mast`, a: ARMS[arm].mast, b: ARMS[arm].mast, ...MAST })
const MASTS = { pnp: mastOf('pnp'), lns: mastOf('lns') }
const POSTS: Part[] = [-1, 1].flatMap(x => [-1, 1].map(y => {
  const at = { x: x * LEGS.x, y: y * LEGS.y }
  return { name: 'a leg', a: at, b: at, r: LEGS.r, from: 0, to: LEGS.to }
}))

export type Touch = {
  /** How far the parts are into each other, mm. */
  depth: number
  /** Such as `the gripper and lns's mast`. */
  what: string
}

/** The worst place where Pisa touches itself, or comes nearer than `gap`; null if it is clear everywhere. */
export function selfTouch(joints: Record<ArmId, ArmJoints>, gap = 0): Touch | null {
  let worst: Touch | null = null
  const found = (depth: number, a: string, b: string) => {
    if (depth > 0 && (!worst || depth > worst.depth)) worst = { depth, what: `${a} and ${b}` }
  }
  const check = (a: Part, b: Part) => {
    const dz = Math.min(a.to, b.to) - Math.max(a.from, b.from) + gap
    if (dz <= 0) return
    found(Math.min(dz, a.r + b.r + gap - segmentDistance(a.a, a.b, b.a, b.b)), a.name, b.name)
  }
  const pnp = parts('pnp', joints.pnp), lns = parts('lns', joints.lns)
  for (const [me, own, other] of [[pnp, 'pnp', 'lns'], [lns, 'lns', 'pnp']] as const) {
    for (const p of [me.upper, me.fore, me.tool]) check(p, MASTS[other])
    for (const p of [me.fore, me.tool]) check(p, MASTS[own])
    const t = me.tool, dz = DECK.to - t.from + gap
    if (dz > 0) found(Math.min(dz, t.r + gap - Math.hypot(Math.max(0, Math.abs(t.a.x) - DECK.x), Math.max(0, Math.abs(t.a.y) - DECK.y))), t.name, 'the wagon')
    for (const p of POSTS) check(t, p)
  }
  for (const a of [pnp.upper, pnp.fore, pnp.tool]) for (const b of [lns.upper, lns.fore, lns.tool]) check(a, b)
  return worst
}
