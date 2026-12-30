/**
 * How to lay a brick. Every step first asks the world whether its goal
 * already holds, so a plan can be stopped anywhere and started again.
 */
import { cmd, dyn, fail, noop, par, seq, wait, while_, sec } from '@nm/plan'
import {
  Cmd, HOPPER, MAX_REACH, PANAMA, PETRA, brickIn, fk, ik, isFinished, jointsOf, JOINT_LIMITS, lns, nextSlot,
  panama, petra, pnp, toSite, toolPose, wagon,
  type ArmId, type Brick, type JointId, type Pose2, type Pose3, type Site, type SitePlan, type Slot,
} from '@nm/site'

/** Pisa drives this far from the wall's centre line. */
export const LANE = 800
/** Petra and Panama park this far ahead of and behind Pisa. */
export const FOLLOW = 1840

// --- Moving a crane ---------------------------------------------------------

/** Highest thing standing around, so tools can pass over it. */
const skyline = (site: Site) => Math.max(0, ...Object.values(site.bricks).filter(b => !b.heldBy).map(b => b.pose.z + b.size.h))

/** Move some joints so that they all arrive together. */
const joints = (site: Site, arm: ArmId, to: Partial<Record<JointId, number>>): SitePlan => {
  const now = jointsOf(site, arm)
  const moves = (Object.keys(to) as JointId[]).map(j => ({ j, to: to[j]!, by: Math.abs(to[j]! - now[j]), ...JOINT_LIMITS[j] })).filter(m => m.by > 0.01)
  const slowest = Math.max(...moves.map(m => m.by / m.speed), 0.2)
  return par(...moves.map(m => cmd(Cmd.actuate(arm, m.j, m.to, Math.max(m.by / slowest, 5)))))
}

/** Bring a tool to a point through the air: up, across, down. */
export const travel = (arm: ArmId, to: Pose3): SitePlan =>
  seq(
    dyn<Site, Cmd>(site => {
      const z = Math.max(to.z, skyline(site) + 90, toolPose(site, arm).z)
      const up = ik(site.pisa.pose, arm, { ...toolPose(site, arm), z }, jointsOf(site, arm))
      return joints(site, arm, { lift: up.ok ? up.joints.lift : JOINT_LIMITS.lift.max })
    }),
    dyn<Site, Cmd>(site => {
      const goal = ik(site.pisa.pose, arm, to, jointsOf(site, arm))
      if (!goal.ok) return fail(goal.reason)
      const { lift, ...around } = goal.joints
      return seq(joints(site, arm, around), dyn<Site, Cmd>(s => joints(s, arm, { lift })))
    }),
  ).named(`${arm} travels to ${Math.round(to.x)}, ${Math.round(to.y)}`)

/** Out of the way, folded over the wagon's end. */
const TUCKED: Record<ArmId, { swing: number; elbow: number }> = {
  pnp: { swing: -40, elbow: 100 },
  lns: { swing: -140, elbow: -100 },
}
export const tuck = (arm: ArmId): SitePlan =>
  dyn<Site, Cmd>(site => {
    const j = jointsOf(site, arm), { swing, elbow } = TUCKED[arm]
    if (Math.abs(j.swing - swing) + Math.abs(j.elbow - elbow) < 2) return noop
    const high = toolPose(site, arm).z > skyline(site) + 80
    return seq(
      high ? noop : dyn<Site, Cmd>(s => joints(s, arm, { lift: Math.min(JOINT_LIMITS.lift.max, j.lift + skyline(s) + 90 - toolPose(s, arm).z) })),
      dyn<Site, Cmd>(s => joints(s, arm, { swing, elbow })),
    )
  }).named(`tuck ${arm}`)

// --- Standing in the right place --------------------------------------------

const reaches = (at: Pose2, arm: ArmId, p: Pose3, margin: number) => {
  const m = fk(at, arm, { lift: 0, swing: 0, elbow: 0, wrist: 0 }).mast
  const d = Math.hypot(p.x - m.x, p.y - m.y)
  return d < MAX_REACH - margin && d > 260
}

type Need = { arm: ArmId; at: Pose3 }

/** A place in the lane from which every need can be met. The current one, if it will do. */
const station = (site: Site, needs: Need[], prefer: number, wallY: number): Pose2 | undefined => {
  const here = site.pisa.pose
  if (Math.abs(here.heading) < 3 && needs.every(n => reaches(here, n.arm, n.at, 20))) return here
  const xs = Array.from({ length: 121 }, (_, i) => prefer + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 25)
  for (const x of xs) {
    const at = { x, y: wallY - LANE, heading: 0 }
    if (needs.every(n => reaches(at, n.arm, n.at, 50))) return at
  }
}

const apart = (a: Pose2, b: Pose2) => Math.hypot(a.x - b.x, a.y - b.y)

/** Stand at `at` with the legs planted. The rest of the fleet comes along. */
export const standAt = (at: Pose2): SitePlan =>
  dyn<Site, Cmd>(site => {
    const arrived = apart(site.pisa.pose, at) < 25 && Math.abs(site.pisa.pose.heading - at.heading) < 3
    const move = seq(
      par(tuck(pnp), tuck(lns)),
      cmd(Cmd.legs(false)),
      par(cmd(Cmd.drive(wagon, at)), ...escort(site, at)),
    )
    return seq(arrived ? noop : move, dyn<Site, Cmd>(s => (s.pisa.legs < 1 ? cmd(Cmd.legs(true)) : noop)))
  }).named(`stand at ${Math.round(at.x)}`)

const petraSpot = (at: Pose2): Pose2 => ({ x: at.x + FOLLOW, y: at.y, heading: 180 })
const panamaSpot = (at: Pose2): Pose2 => ({ x: at.x - FOLLOW, y: at.y, heading: 0 })
const escort = (site: Site, at: Pose2): SitePlan[] => [
  site.petra && apart(site.petra.pose, petraSpot(at)) > 30 ? cmd(Cmd.drive(petra, petraSpot(at))) : noop,
  site.panama && apart(site.panama.pose, panamaSpot(at)) > 30 ? cmd(Cmd.drive(panama, panamaSpot(at))) : noop,
]

// --- Getting a brick --------------------------------------------------------

const fits = (b: Brick, slot: Slot) => Math.abs(b.size.l - slot.size.l) < 1 && b.color === slot.color

/** Loose bricks that fit a slot, best first: whatever blocks the slot, then the top of a stack. */
export const looseBricks = (site: Site, slot: Slot): Brick[] => {
  const used = new Set(site.wall.slots.map(s => brickIn(site, s)?.id))
  const all = Object.values(site.bricks)
  const free = all.filter(b => !b.heldBy && b.asleep && !used.has(b.id) && fits(b, slot))
  const covered = (b: Brick) =>
    all.some(o => o !== b && o.pose.z > b.pose.z + 20 && Math.hypot(o.pose.x - b.pose.x, o.pose.y - b.pose.y) < 90)
  const off = (b: Brick) => Math.hypot(b.pose.x - slot.pose.x, b.pose.y - slot.pose.y)
  const cost = (b: Brick) => (off(b) < 200 && Math.abs(b.pose.z - slot.pose.z) < 60 ? -1e6 : 0) + off(b) - b.pose.z * 4
  return free.filter(b => !covered(b)).sort((a, b) => cost(a) - cost(b))
}

/** Do two boxes overlap by more than a graze? Bricks on a site lie along the wall. */
const clash = (a: { pose: Pose3; size: Brick['size'] }, b: { pose: Pose3; size: Brick['size'] }) =>
  Math.abs(a.pose.x - b.pose.x) < (a.size.l + b.size.l) / 2 - 3 && Math.abs(a.pose.y - b.pose.y) < (a.size.w + b.size.w) / 2 - 3 &&
  Math.abs(a.pose.z - b.pose.z) < (a.size.h + b.size.h) / 2 - 3

/** A brick that lies where this slot is but does not fit it, such as part of an older wall. One that fits is used instead. */
const inTheWay = (site: Site, slot: Slot): Brick | undefined => {
  const all = Object.values(site.bricks)
  const used = new Set(site.wall.slots.map(s => brickIn(site, s)?.id))
  const under = (b: Brick) => all.some(o => clash(o, { ...b, pose: { ...b.pose, z: b.pose.z + b.size.h } }) && o.pose.z > b.pose.z + 20)
  return all.find(b => !b.heldBy && b.asleep && !used.has(b.id) && !fits(b, slot) && clash(b, slot) && !under(b))
}

/** Pick a brick that lies still at a known place. Ends empty-handed if it is moved meanwhile. */
export const pickUp = (brick: Brick): SitePlan => {
  const above = { ...brick.pose, z: brick.pose.z + 120 }
  return seq(
    travel(pnp, above),
    cmd(Cmd.release()),
    cmd(Cmd.line(pnp, brick.pose, 300)),
    cmd(Cmd.grip()),
    cmd(Cmd.line(pnp, above, 400)),
  ).recover(reason => dyn<Site, Cmd>(s => {
    const p = s.bricks[brick.id]?.pose
    return p && Math.hypot(p.x - brick.pose.x, p.y - brick.pose.y, p.z - brick.pose.z) < 5 ? fail(reason) : noop
  })).named(`pick up ${brick.id}`)
}

/** Have Petra put a fitting brick on its tray, then take it. */
const takeFromPetra = (slot: Slot): SitePlan =>
  dyn<Site, Cmd>(site => {
    const p = site.petra!
    const waiting = p.tray ? site.bricks[p.tray] : undefined
    if (waiting && !fits(waiting, slot)) return seq(pickUp(waiting), putAside)
    const half = slot.size.l < 150
    const bay = p.bays.findIndex(b => b.count > 0 && b.color === slot.color && !!b.half === half)
    if (!waiting && bay < 0) return fail(`Petra has no ${half ? 'half' : 'whole'} ${slot.color} bricks left`)
    const spot = petraSpot(site.pisa.pose)
    return seq(
      apart(p.pose, spot) > 60 ? cmd(Cmd.drive(petra, spot)) : noop,
      par(waiting ? noop : cmd(Cmd.dispense(bay)), dyn<Site, Cmd>(s => {
        const tray = toSite(s.petra!.pose, PETRA.tray)
        return travel(pnp, { ...tray, z: PETRA.tray.z + 120, yaw: s.petra!.pose.heading + PETRA.tray.yaw })
      })),
      dyn<Site, Cmd>(s => {
        const b = s.bricks[s.petra!.tray ?? '']
        return b ? pickUp(b) : noop
      }),
    )
  }).named('take from Petra')

/** Put down whatever is in the gripper, on free ground behind Pisa. */
export const putAside: SitePlan = dyn<Site, Cmd>(site => {
  const held = site.pisa.pnp.holding
  if (!held) return noop
  const { x, y } = site.pisa.pose
  const free = (px: number, py: number) => Object.values(site.bricks).every(b => b.heldBy || Math.abs(b.pose.x - px) > 240 || Math.abs(b.pose.y - py) > 145)
  for (const dy of [-600, -750, -900, -1050]) for (const dx of [300, 0, 600, -250, 900, -500]) {
    const at = { x: x + dx, y: y + dy, z: 0, yaw: 0 }
    if (!free(at.x, at.y) || !reaches(site.pisa.pose, pnp, at, 30)) continue
    const above = { ...at, z: 150 }
    return seq(travel(pnp, above), cmd(Cmd.line(pnp, at, 300)), cmd(Cmd.release()), cmd(Cmd.line(pnp, above, 400)))
  }
  return fail('No free ground to put this brick on')
}).named('put aside')

/** Hold a brick that fits the slot. */
export const holdBrickFor = (slot: Slot): SitePlan =>
  dyn<Site, Cmd>(site => {
    const id = site.pisa.pnp.holding
    if (id && fits(site.bricks[id], slot)) return noop
    if (id) return seq(putAside, holdBrickFor(slot))
    const loose = looseBricks(site, slot).find(b => reaches(site.pisa.pose, pnp, b.pose, 20))
    if (loose) return pickUp(loose)
    return site.petra ? takeFromPetra(slot) : fail(`No ${slot.color} brick of ${slot.size.l} mm within reach`)
  }).named('hold a brick')

// --- Mortar -----------------------------------------------------------------

/** Litres in a joint under a brick, plus a little to squeeze out. */
const bedVolume = (site: Site, slot: Slot) => ((slot.size.l * slot.size.w * site.wall.joint) / 1e6) * 1.15

const lumpsAround = (site: Site, slot: Slot) =>
  Object.values(site.mortar).filter(m => Math.abs(m.pose.z - (slot.pose.z - site.wall.joint)) < 9 && Math.abs(m.pose.y - slot.pose.y) < slot.size.w / 2)

/** The part of the bed that still needs mortar, as fractions of the brick's length. */
const bareBed = (site: Site, slot: Slot): [from: number, to: number] | undefined => {
  const under = lumpsAround(site, slot).filter(m => Math.abs(m.pose.x - slot.pose.x) < slot.size.l / 2)
  if (under.reduce((v, m) => v + m.volume, 0) <= bedVolume(site, slot) * 0.6) return [0, 1]
  // It has to reach both sides of the middle, or the brick tips off.
  const reaches = (side: number) => under.some(m => (m.pose.x - slot.pose.x) * side + m.size.l / 2 > slot.size.l / 6)
  const left = reaches(-1), right = reaches(1)
  return left && right ? undefined : left ? [0.5, 1] : right ? [0, 0.5] : [0, 1]
}

/** Is there mortar for this brick to lie in already? */
export const hasBed = (site: Site, slot: Slot) => !bareBed(site, slot)

/** Fill the hopper from Panama when there is less than `litres` in it. */
export const ensureHopper = (litres: number): SitePlan =>
  dyn<Site, Cmd>(site => {
    if (site.pisa.lns.mortar >= litres) return noop
    if (!site.panama) return fail('The hopper is empty, and there is no Panama to fill it')
    const spot = panamaSpot(site.pisa.pose)
    return seq(
      apart(site.panama.pose, spot) > 60 ? cmd(Cmd.drive(panama, spot)) : noop,
      dyn<Site, Cmd>(s => {
        const lip = toSite(s.panama!.pose, PANAMA.chute)
        const under = { ...lip, z: PANAMA.chute.z - HOPPER.inletAbove - 40, yaw: 0 }
        // The hopper is taller than the chute is high, so it slides in from the side.
        const before = { ...under, x: under.x + 260 }
        return seq(
          travel(lns, before),
          cmd(Cmd.line(lns, under, 250)),
          cmd(Cmd.pour(HOPPER.capacity)),
          cmd(Cmd.line(lns, before, 250)),
        )
      }),
    )
  }).named('fill the hopper')

/** Lay the bed for a brick, and butter the joints next to bricks that are already there. */
export const layMortar = (slot: Slot): SitePlan =>
  dyn<Site, Cmd>(site => {
    const bare = bareBed(site, slot)
    if (!bare) return noop
    const litres = bedVolume(site, slot) * (bare[1] - bare[0])
    const j = site.wall.joint
    const { x, y } = slot.pose, z = slot.pose.z - j, half = slot.size.l / 2
    const neighbour = (side: 1 | -1) =>
      site.wall.slots.find(s => s.course === slot.course && Math.abs(s.pose.x + (side * s.size.l) / 2 * -1 - (x + side * (half + j))) < 2)
    const sides = ([-1, 1] as const).filter(s => {
      const n = neighbour(s)
      return n && brickIn(site, n)
    })
    const along = (k: number) => ({ x: x + (2 * k - 1) * (half - 12), y, z: z + 24, yaw: 0 })
    const from = along(bare[0]), to = along(bare[1])
    return seq(
      ensureHopper(litres + 0.15),
      travel(lns, { ...from, z: z + 110 }),
      cmd(Cmd.line(lns, from, 300)),
      cmd(Cmd.vibrate(lns, true)),
      cmd(Cmd.extrude(to, litres)),
      ...sides.map(side => {
        const jx = x + side * (half + j / 2)
        return seq(
          cmd(Cmd.line(lns, { x: jx, y: y - 36, z: z + 62, yaw: 0 }, 300)),
          cmd(Cmd.extrude({ x: jx, y: y + 36, z: z + 62, yaw: 0 }, 0.05, 120)),
        )
      }),
      cmd(Cmd.vibrate(lns, false)),
      dyn<Site, Cmd>(s => cmd(Cmd.line(lns, { ...toolPose(s, lns), z: z + 140 }, 400))),
    )
  }).named('lay mortar')

// --- The brick --------------------------------------------------------------

/** Press the held brick into its bed and let go. */
export const setBrick = (slot: Slot): SitePlan => {
  const above = (dz: number) => ({ ...slot.pose, z: slot.pose.z + dz })
  return dyn<Site, Cmd>(site => {
    const id = site.pisa.pnp.holding!
    return seq(
      travel(pnp, above(100)),
      cmd(Cmd.line(pnp, above(25), 300)),
      cmd(Cmd.vibrate(pnp, true)),
      cmd(Cmd.line(pnp, slot.pose, 50)),
      cmd(Cmd.vibrate(pnp, false)),
      cmd(Cmd.release()),
      cmd(Cmd.line(pnp, above(100), 400)),
      wait<Site>(s => s.bricks[id]?.asleep ?? true, sec(3)),
    )
  }).named('set the brick')
}

/** Everything it takes to get a brick into one slot, from wherever things stand now. */
export const placeBrick = (slot: Slot): SitePlan =>
  dyn<Site, Cmd>(site => {
    const wallY = slot.pose.y
    // The nozzle has to get to both ends of the brick.
    const end = slot.size.l / 2 + site.wall.joint
    const ends = [-end, end].map((dx): Need => ({ arm: lns, at: { ...slot.pose, x: slot.pose.x + dx } }))
    const place: Need[] = [{ arm: pnp, at: slot.pose }, ...(hasBed(site, slot) ? [] : ends)]
    const held = site.pisa.pnp.holding
    const ready = held !== null && fits(site.bricks[held], slot)
    // Standing a little ahead of the brick covers the ones that follow, too.
    const prefer = slot.pose.x + 300
    const work = par<Site, Cmd>(holdBrickFor(slot), seq(layMortar(slot), tuck(lns)))
    // The brick can get lost on the way. Then look again.
    const set = dyn<Site, Cmd>(s => (s.pisa.pnp.holding ? setBrick(slot) : placeBrick(slot)))

    const obstacle = inTheWay(site, slot)
    const beside = obstacle && station(site, [{ arm: pnp, at: obstacle.pose }], obstacle.pose.x - 300, wallY)
    if (obstacle && beside) return seq(standAt(beside), putAside, pickUp(obstacle), putAside, placeBrick(slot))

    const sources = ready || site.petra ? [undefined] : looseBricks(site, slot).slice(0, 12)
    if (!sources.length) return fail(`There is no loose ${slot.color} brick of ${slot.size.l} mm on the site`)
    for (const b of sources) {
      const at = station(site, b ? [...place, { arm: pnp, at: b.pose }] : place, prefer, wallY)
      if (at) return seq(standAt(at), work, set)
    }
    // No single place will do: fetch first, then come back.
    const fetch = station(site, [{ arm: pnp, at: sources[0]!.pose }], sources[0]!.pose.x - 300, wallY)
    const at = station(site, place, prefer, wallY)
    if (!fetch || !at) return fail(`Pisa cannot get to ${slot.id}`)
    return seq(standAt(fetch), holdBrickFor(slot), dyn<Site, Cmd>(s => standAt(station(s, place, prefer, wallY)!)), work, set)
  }).named(`place ${slot.id}`)

/** Keep placing the first missing brick until none is missing. */
export const buildWall: SitePlan = seq<Site, Cmd>(
  while_(site => !isFinished(site), dyn(site => placeBrick(nextSlot(site)!))),
  par(tuck(pnp), tuck(lns)),
).named('build the wall')
