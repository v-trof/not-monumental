/** The mock robots: carries out commands against the world, one tick at a time. */
import {
  HOPPER, JOINT_LIMITS, PANAMA, PETRA, TICK, WAAL, cmdText, driveJoint, fk, ik, jointsOf, ramp, selfTouch, toSite, toolPose, wrap,
  type ArmId, type Cmd, type JointId, type Pose2, type Pose3, type Site,
} from '../core/site.ts'
import { overlap } from '../core/geometry.ts'
import { Draft, machineRect, physics, released, squash, stiffMortar, surfaceAt } from './physics.ts'
import type { CmdState } from './interp.ts'

export { TICK }

export type Active = {
  readonly id: number
  readonly cmd: Cmd
  /** Seconds. */
  readonly startedAt: number
  readonly minDuration: number
  /** Progress, private to each command. Replaced, never mutated. */
  readonly s: any
  readonly state: CmdState
}

/** Private state of a command that has finished but must last a little longer. */
const DONE = Symbol('done')
const OK: CmdState = { status: 'ok' }
const JOINTS: JointId[] = ['lift', 'swing', 'elbow', 'wrist']
const near = (a: number, b: number) => Math.abs(wrap(a - b))
/** Angle between two brick directions, which repeat every half turn. */
const nearFlat = (a: number, b: number) => Math.min(near(a, b), near(a + 180, b))

/** What a command occupies while it runs. Two commands cannot use the same thing at once. */
export function uses(c: Cmd): string[] {
  switch (c.type) {
    case 'actuate':
    case 'setpoint': return [`${c.machine} ${c.joint}`]
    case 'line':
    case 'extrude': return JOINTS.map(j => `${c.machine} ${j}`)
    case 'grip':
    case 'release': return ['pnp gripper']
    case 'drive': return c.machine === 'wagon' ? ['wagon'] : [c.machine]
    case 'legs': return ['wagon']
    case 'dispense': return ['petra']
    case 'restock': return [c.machine]
    case 'pour': return ['panama']
    default: return []
  }
}

/** Repeatable noise in -1..1, so re-running history gives the same result. */
const noise = (seed: number) => {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453
  return (x - Math.floor(x)) * 2 - 1
}

type Fail = { fail: string }
const fail = (reason: string): Fail => ({ fail: reason })

/** The first number in a command that would break the simulation, if any. */
function badNumber(c: Cmd): string | undefined {
  const x = c as any
  const need: [string, unknown][] =
    c.type === 'line' || c.type === 'extrude' ? ['x', 'y', 'z', 'yaw'].map(k => [`to.${k}`, x.to?.[k]])
    : c.type === 'drive' ? ['x', 'y', 'heading'].map(k => [`to.${k}`, x.to?.[k]])
    : c.type === 'pour' ? [['litres', x.litres]] : []
  if (c.type === 'extrude') need.push(['volume', x.volume])
  for (const [k, v] of need) if (!Number.isFinite(v)) return `${k} is ${v}, not a number`
  if (x.speed !== undefined && !(x.speed > 0)) return `speed is ${x.speed}, but must be more than 0`
}

/** Is a brick between the jaws? */
const inJaws = (b: { pose: Pose3 }, t: Pose3) =>
  Math.hypot(b.pose.x - t.x, b.pose.y - t.y) <= 20 && Math.abs(b.pose.z - t.z) <= 12 && nearFlat(b.pose.yaw, t.yaw) <= 6

/** Check a command and set up its private state. */
function begin(w: Site, c: Cmd, id: number): Fail | { s: any } {
  const bad = badNumber(c)
  if (bad) return fail(`${c.type}: ${bad}`)
  const planted = () => (w.pisa.legs < 1 ? fail(`${c.type} needs the legs planted. Send Cmd.legs(true) first.`) : null)
  switch (c.type) {
    case 'actuate':
    case 'setpoint': {
      const lim = JOINT_LIMITS[c.joint]
      if (!lim) return fail(`${c.machine} has no joint "${c.joint}"`)
      if (!(c.to >= lim.min - 0.01 && c.to <= lim.max + 0.01)) return fail(`${c.joint} ${Math.round(c.to)} is outside ${lim.min}..${lim.max}`)
      return { s: null }
    }
    case 'line':
    case 'extrude': {
      const p = planted()
      if (p) return p
      if (c.type === 'extrude') {
        if (!w.pisa.lns.vibrating) return fail('Mortar does not flow without vibration. Send Cmd.vibrate(lns, true) first.')
        if (w.pisa.lns.mortar <= 0.01) return fail('The hopper is empty')
      }
      const from = toolPose(w, c.machine)
      // Turn the short way; bricks and nozzle are the same after half a turn.
      let turn = wrap(c.to.yaw - from.yaw)
      if (Math.abs(turn) > 90) turn -= Math.sign(turn) * 180
      const r = ik(w.pisa.pose, c.machine, c.to, jointsOf(w, c.machine))
      if (!r.ok) return fail(r.reason)
      const len = Math.max(Math.hypot(c.to.x - from.x, c.to.y - from.y, c.to.z - from.z), Math.abs(turn) * 2)
      return { s: { from, turn, len, at: 0, v: 0, laid: 0, owed: 0, last: { x: from.x, y: from.y } } }
    }
    case 'grip': {
      const p = planted()
      if (p) return p
      if (w.pisa.pnp.holding) return fail(`The gripper already holds ${w.pisa.pnp.holding}`)
      const t = toolPose(w, 'pnp')
      let best: { id: string; d: number } | undefined
      for (const k in w.bricks) {
        const b = w.bricks[k], d = Math.hypot(b.pose.x - t.x, b.pose.y - t.y)
        if (b.heldBy === 'pnp' || !inJaws(b, t)) continue
        if (!best || d < best.d) best = { id: k, d }
      }
      return best ? { s: { brick: best.id } } : fail(`No brick between the jaws at ${Math.round(t.x)}, ${Math.round(t.y)}, ${Math.round(t.z)}`)
    }
    case 'release': return planted() ?? { s: null }
    case 'vibrate':
    case 'say': return { s: null }
    case 'legs': return { s: null }
    case 'drive': {
      const m = c.machine === 'wagon' ? w.pisa : w[c.machine]
      if (!m) return fail(`There is no ${c.machine} on this site`)
      if (c.machine === 'wagon' && w.pisa.legs > 0) return fail('Cannot drive with the legs down. Send Cmd.legs(false) first.')
      if (c.machine === 'petra' && w.petra!.dispense) return fail('Petra is dispensing')
      // Wheels slip: Pisa ends up near, not at, its goal. Plans must look at where it is.
      const slip = c.machine === 'wagon' ? 1 : 0
      const to: Pose2 = { x: c.to.x + noise(id) * 8 * slip, y: c.to.y + noise(id + 0.3) * 5 * slip, heading: c.to.heading + noise(id + 0.7) * 0.4 * slip }
      const dx = to.x - m.pose.x, dy = to.y - m.pose.y, dist = Math.hypot(dx, dy)
      let travel = m.pose.heading, dir = 1
      if (dist > 15) {
        travel = (Math.atan2(dy, dx) * 180) / Math.PI
        if (near(travel, m.pose.heading) > 90) {
          travel = wrap(travel + 180)
          dir = -1
        }
      }
      return { s: { phase: 0, to, travel, dir, dist: dist > 15 ? dist : 0, start: m.pose, at: 0, v: 0 } }
    }
    case 'dispense': {
      const p = w.petra
      if (!p) return fail('There is no petra on this site')
      const bay = p.bays[c.bay]
      if (!bay) return fail(`Petra has bays 0 to ${p.bays.length - 1}, not ${c.bay}`)
      if (!bay.count) return fail(`Bay ${c.bay} is empty`)
      if (p.tray) return fail('There is still a brick on the tray')
      return { s: { progress: 0 } }
    }
    case 'restock': {
      const m = w[c.machine], at = c.machine === 'petra' ? w.yard?.bricks : w.yard?.mortar
      if (!m) return fail(`There is no ${c.machine} on this site`)
      if (!at) return fail('This site has no yard')
      const off = Math.hypot(m.pose.x - at.x, m.pose.y - at.y)
      if (off > 300) return fail(`${c.machine} is ${Math.round(off)} mm away from its place in the yard`)
      return { s: { left: RESTOCK } }
    }
    case 'pour': {
      const p = w.panama
      if (!p) return fail('There is no panama on this site')
      if (p.mortar <= 0.01) return fail('Panama is out of mortar')
      const lip = toSite(p.pose, PANAMA.chute), t = toolPose(w, 'lns')
      const off = Math.hypot(t.x - lip.x, t.y - lip.y), inlet = t.z + HOPPER.inletAbove
      if (off > 100) return fail(`The hopper is ${Math.round(off)} mm away from the chute`)
      if (inlet > PANAMA.chute.z - 10) return fail(`The hopper is too high to go under the chute`)
      return { s: { left: c.litres } }
    }
  }
}

/** Seconds it takes to fill Petra or Panama. */
const RESTOCK = 60
/** How long an arm that is stopped short of a collision waits for the way to clear. */
const PATIENCE = 3

const touching = (w: Site) => selfTouch({ pnp: jointsOf(w, 'pnp'), lns: jointsOf(w, 'lns') })

/**
 * Pisa's interlock. Moves an arm, unless that makes Pisa touch itself: then
 * the arm stays where it was. Returns what it would have touched.
 */
function guarded(w: Site, arm: ArmId, move: () => void): string | null {
  const js = w.pisa[arm].joints
  const was = JOINTS.map(j => js[j].pos), before = touching(w)
  move()
  if (JOINTS.every((j, i) => js[j].pos === was[i])) return null
  const hit = touching(w)
  // One that is already touching, having been put there by hand, may move away.
  if (!hit || hit.depth <= (before?.depth ?? 0) + 1e-6) return null
  JOINTS.forEach((j, i) => { js[j] = { ...js[j], pos: was[i], vel: 0 } })
  return hit.what
}

/** Keep a stopped arm's command waiting, and give up on it after a while. */
const hold = (s: any, what: string, dt: number): { s: any } | Fail => {
  const held = (s?.held ?? 0) + dt
  return held > PATIENCE ? fail(`Stopped: ${what} would collide`) : { s: { ...s, held } }
}

function setTool(d: Draft, arm: ArmId, to: Pose3): { fail: string } | { hold: string } | null {
  const js = d.w.pisa[arm].joints
  const r = ik(d.w.pisa.pose, arm, to, jointsOf(d.w, arm), { symmetric: false, keepElbow: true })
  if (!r.ok) return fail(r.reason)
  const what = guarded(d.w, arm, () => {
    for (const j of JOINTS) js[j] = { pos: r.joints[j], target: r.joints[j], vel: 0 }
  })
  if (!what) return null
  for (const j of JOINTS) js[j].target = js[j].pos
  return { hold: what }
}

const NOZZLE = 60
/** Leave mortar behind the nozzle. */
function lay(d: Draft, from: { x: number; y: number }, to: Pose3, litres: number) {
  const len = Math.max(4, Math.hypot(to.x - from.x, to.y - from.y))
  const dir = len > 4 ? (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI : to.yaw
  const x = (from.x + to.x) / 2, y = (from.y + to.y) / 2
  // The nozzle is a slot across the tool's X axis: wide when moving along it, narrow when moving sideways.
  const wide = nearFlat(dir, to.yaw) < 45
  const w = wide ? NOZZLE : 15
  const id = d.id('mortar')
  d.putLump({
    id, volume: litres, bedded: false,
    pose: { x, y, z: surfaceAt(d.w, x, y, to.z), yaw: dir },
    size: { l: len, w, h: (litres * 1e6) / (len * w) },
  })
  const m = d.w.mortar[id]
  if (m.size.h > 60) squash(m, 60)
}

/** What the joints did this tick: which have arrived, and which arms were stopped. */
type Swung = { arrived: Set<string>; stopped: Partial<Record<ArmId, string>> }

/** Move all joints that have a target of their own. They move first, so that both arms' motion is known to be safe. */
function swing(d: Draft, active: readonly Active[], dt: number): Swung {
  const out: Swung = { arrived: new Set(), stopped: {} }
  const speeds = new Map<string, number | undefined>(), taken = new Set<string>()
  for (const { cmd: c, s, state } of active) {
    if (state.status !== 'running') continue
    if (c.type === 'actuate' && s !== DONE) {
      d.w.pisa[c.machine].joints[c.joint].target = c.to
      speeds.set(`${c.machine} ${c.joint}`, c.speed)
    } else if (c.type !== 'setpoint') for (const u of uses(c)) taken.add(u)
  }
  for (const arm of ['pnp', 'lns'] as const) {
    const js = d.w.pisa[arm].joints, there: string[] = []
    const what = guarded(d.w, arm, () => {
      for (const j of JOINTS) {
        const id = `${arm} ${j}`
        if (!taken.has(id) && driveJoint(js[j], j, speeds.get(id), dt)) there.push(id)
      }
    })
    if (what) out.stopped[arm] = what
    else for (const id of there) out.arrived.add(id)
  }
  return out
}

/** Advance one command. Returns its new private state, or how it ended. */
function advance(d: Draft, a: Active, dt: number, arms: Swung): { s: any } | { done: true } | Fail {
  const w = d.w, c = a.cmd
  switch (c.type) {
    case 'actuate': {
      const what = arms.stopped[c.machine]
      if (!what) return arms.arrived.has(`${c.machine} ${c.joint}`) ? { done: true } : { s: null }
      const r = hold(a.s, what, dt), j = w.pisa[c.machine].joints[c.joint]
      if ('fail' in r) j.target = j.pos
      return r
    }
    case 'setpoint':
      w.pisa[c.machine].joints[c.joint].target = c.to
      return { done: true }
    case 'line':
    case 'extrude': {
      const s = a.s, v = ramp(s.v, s.len - s.at, c.speed, 900, dt)
      const at = Math.min(s.len, s.at + v * dt), k = s.len ? at / s.len : 1
      const p: Pose3 = {
        x: s.from.x + (c.to.x - s.from.x) * k, y: s.from.y + (c.to.y - s.from.y) * k,
        z: s.from.z + (c.to.z - s.from.z) * k, yaw: s.from.yaw + s.turn * k,
      }
      const held = c.machine === 'pnp' ? w.pisa.pnp.holding : null
      if (held && !w.pisa.pnp.vibrating && p.z < s.from.z - 0.1 && stiffMortar(w, { ...w.bricks[held], pose: p }))
        return fail('The mortar is too stiff to press a brick into. Send Cmd.vibrate(pnp, true) first.')
      const bad = setTool(d, c.machine, p)
      if (bad) return 'fail' in bad ? bad : hold({ ...s, v: 0 }, bad.hold, dt)
      let { laid, owed, last } = s
      if (c.type === 'extrude') {
        const out = Math.min(w.pisa.lns.mortar, c.volume * k - laid)
        w.pisa.lns.mortar -= out
        w.pisa.lns.flow = out / dt
        laid += out
        owed += out
        const gap = Math.hypot(p.x - last.x, p.y - last.y)
        const over = k >= 1 || w.pisa.lns.mortar <= 0
        if (owed > 0 && (gap >= 45 || over)) {
          lay(d, last, p, owed)
          owed = 0
          last = { x: p.x, y: p.y }
        }
        if (k < 1 && w.pisa.lns.mortar <= 1e-6) return fail('The hopper ran empty')
      }
      return k >= 1 ? { done: true } : { s: { ...s, at, v, laid, owed, last, held: 0 } }
    }
    case 'grip': {
      const g = w.pisa.pnp, b = w.bricks[a.s.brick]
      if (!b) return fail('The brick is gone')
      g.jaw = Math.max(b.size.w, g.jaw - 180 * dt)
      if (g.jaw > b.size.w) return { s: a.s }
      if (!inJaws(b, toolPose(w, 'pnp'))) return fail('The brick moved away')
      const mine = d.brick(b.id)
      released(d, mine)
      if (w.petra?.tray === b.id) w.petra.tray = null
      mine.heldBy = 'pnp'
      mine.asleep = false
      mine.vel = { x: 0, y: 0, z: 0 }
      g.holding = b.id
      return { done: true }
    }
    case 'release': {
      const g = w.pisa.pnp
      if (g.holding) {
        const b = d.brick(g.holding)
        b.heldBy = null
        b.asleep = false
        g.holding = null
      }
      g.jaw = Math.min(130, g.jaw + 180 * dt)
      return g.jaw >= 130 ? { done: true } : { s: null }
    }
    case 'vibrate':
      w.pisa[c.machine].vibrating = c.on
      return { done: true }
    case 'say': return { done: true }
    case 'legs': {
      const step = dt / 1.4
      w.pisa.legs = c.down ? Math.min(1, w.pisa.legs + step) : Math.max(0, w.pisa.legs - step)
      return w.pisa.legs === (c.down ? 1 : 0) ? { done: true } : { s: null }
    }
    case 'drive': return advanceDrive(d, a, dt)
    case 'dispense': {
      const progress = Math.min(1, a.s.progress + dt / 3), p = w.petra!
      p.dispense = { bay: c.bay, progress }
      if (progress < 1) return { s: { progress } }
      const bay = p.bays[c.bay]
      p.bays = p.bays.map((b, i) => (i === c.bay ? { ...b, count: b.count - 1 } : b))
      p.dispense = null
      const id = d.id('brick')
      d.putBrick({
        id, size: bay.half ? { ...WAAL, l: 100 } : WAAL, color: bay.color, heldBy: 'petra',
        pose: trayPose(p.pose), vel: { x: 0, y: 0, z: 0 }, asleep: true,
      })
      p.tray = id
      return { done: true }
    }
    case 'restock': {
      const left = a.s.left - dt
      if (left > 0) return { s: { left } }
      if (c.machine === 'petra') w.petra!.bays = w.petra!.bays.map(b => ({ ...b, count: PETRA.perBay }))
      else w.panama!.mortar = PANAMA.capacity
      return { done: true }
    }
    case 'pour': {
      const p = w.panama!, h = w.pisa.lns
      const n = Math.min(PANAMA.pourRate * dt, a.s.left, p.mortar, HOPPER.capacity - h.mortar)
      p.mortar -= n
      h.mortar += n
      const left = a.s.left - n
      const go = left > 1e-6 && p.mortar > 1e-6 && h.mortar < HOPPER.capacity - 1e-6
      p.pouring = go
      return go ? { s: { left } } : { done: true }
    }
  }
}

const trayPose = (p: Pose2): Pose3 => ({ ...toSite(p, PETRA.tray), z: PETRA.tray.z, yaw: wrap(p.heading + PETRA.tray.yaw) })

const TURN = 55
function advanceDrive(d: Draft, a: Active, dt: number): { s: any } | { done: true } | Fail {
  const w = d.w, c = a.cmd as Extract<Cmd, { type: 'drive' }>
  const m = c.machine === 'wagon' ? w.pisa : w[c.machine]!
  const s = { ...a.s }, was = machineRect(m.pose)
  m.pose = { ...m.pose }
  const turn = (to: number) => {
    const left = wrap(to - m.pose.heading)
    s.v = ramp(s.v, Math.abs(left), TURN, 90, dt)
    if (s.v * dt >= Math.abs(left)) {
      m.pose.heading = wrap(to)
      s.v = 0
      return true
    }
    m.pose.heading = wrap(m.pose.heading + Math.sign(left) * s.v * dt)
    return false
  }
  m.speed = 0
  m.driving = c.to
  if (s.phase === 0 && (!s.dist || turn(s.travel))) s.phase = 1
  else if (s.phase === 1) {
    s.v = ramp(s.v, s.dist - s.at, c.speed ?? 550, 600, dt)
    s.at = Math.min(s.dist, s.at + s.v * dt)
    const k = s.dist ? s.at / s.dist : 1
    m.pose.x = s.start.x + (s.to.x - s.start.x) * k
    m.pose.y = s.start.y + (s.to.y - s.start.y) * k
    m.speed = k < 1 ? s.v * s.dir : 0
    if (k >= 1) {
      s.phase = 2
      s.v = 0
    }
  } else if (s.phase === 2 && turn(s.to.heading)) {
    m.driving = null
    return { done: true }
  }
  for (const [name, o] of [['pisa', w.pisa], ['petra', w.petra], ['panama', w.panama]] as const)
    if (o && o !== m) {
      const hit = overlap(machineRect(m.pose), machineRect(o.pose))
      // Already touching (moved there by hand): it may still drive away.
      if (!hit || hit.depth <= (overlap(was, machineRect(o.pose))?.depth ?? 0) + 1e-6) continue
      m.speed = 0
      m.driving = null
      m.pose = a.s.last ?? a.s.start
      return fail(`Stopped: ${c.machine} would hit ${name}`)
    }
  s.last = m.pose
  return { s }
}

/** Send a command. It may be refused at once. */
export function send(w: Site, active: readonly Active[], id: number, cmd: Cmd, now: number, minDuration: number): Active {
  const base = { id, cmd, startedAt: now, minDuration, s: null }
  const mine = uses(cmd)
  for (const o of active) {
    const clash = o.state.status === 'running' && uses(o.cmd).find(u => mine.includes(u))
    if (clash) return { ...base, state: { status: 'failed', error: `${clash} is busy with \`${cmdText(o.cmd)}\`` } }
  }
  const r = begin(w, cmd, id)
  return 'fail' in r ? { ...base, state: { status: 'failed', error: r.fail } } : { ...base, s: r.s, state: { status: 'running' } }
}

export function tick(prev: Site, active: readonly Active[], now: number): { world: Site; active: Active[]; rested: string[] } {
  const d = new Draft(prev), dt = TICK
  const { pisa } = d.w
  pisa.lns.flow = 0
  const before = [prev.pisa.pose, prev.petra?.pose, prev.panama?.pose]
  const arms = swing(d, active, dt)
  const next = active.map((a): Active => {
    if (a.state.status !== 'running') return a
    if (a.s === DONE) return now + dt - a.startedAt >= a.minDuration ? { ...a, state: OK } : a
    const r = advance(d, a, dt, arms)
    if ('fail' in r) return { ...a, state: { status: 'failed', error: r.fail } }
    if ('s' in r) return { ...a, s: r.s }
    return now + dt - a.startedAt >= a.minDuration - 1e-9 ? { ...a, s: DONE, state: OK } : { ...a, s: DONE }
  })

  if (pisa.pnp.holding) Object.assign(d.brick(pisa.pnp.holding).pose, fk(pisa.pose, 'pnp', jointsOf(d.w, 'pnp')).tool)
  if (d.w.petra?.tray) Object.assign(d.brick(d.w.petra.tray).pose, trayPose(d.w.petra.pose))
  if (d.w.panama && d.w.panama.mortar > 0) d.w.panama.paddle = (d.w.panama.paddle + 70 * dt) % 360

  const moving = [d.w.pisa.pose, d.w.petra?.pose, d.w.panama?.pose].filter((p, i) => p && p !== before[i] && (p.x !== before[i]!.x || p.y !== before[i]!.y || p.heading !== before[i]!.heading)) as Pose2[]
  physics(d, dt, moving)
  d.w.time = now + dt
  return { world: d.w, active: next, rested: d.rested }
}

/** Stop everything where it is. */
export function halt(w: Site): Site {
  const d = new Draft(w)
  d.w.pisa.speed = 0
  d.w.pisa.driving = null
  d.w.pisa.lns.flow = 0
  for (const arm of ['pnp', 'lns'] as const) {
    d.w.pisa[arm].vibrating = false
    for (const j of JOINTS) d.w.pisa[arm].joints[j] = { ...d.w.pisa[arm].joints[j], target: d.w.pisa[arm].joints[j].pos, vel: 0 }
  }
  if (d.w.petra) { d.w.petra.speed = 0; d.w.petra.driving = null; d.w.petra.dispense = null }
  if (d.w.panama) { d.w.panama.speed = 0; d.w.panama.driving = null; d.w.panama.pouring = false }
  return d.w
}

export const settling = (w: Site) => {
  for (const k in w.bricks) if (!w.bricks[k].asleep && !w.bricks[k].heldBy) return true
  return false
}
