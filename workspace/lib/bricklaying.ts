/**
 * How to lay a brick. Every step first asks the world whether its goal
 * already holds, so a plan can be stopped anywhere and started again.
 */
import { cmd, dyn, fail, ms, noop, par, sec, seq, sleep, wait, while_ } from '@nm/plan'
import {
  Cmd, FOLDED, HOPPER, JOINT_LIMITS, MAX_REACH, PANAMA, PETRA, armRoute, brickIn, canWorkAt, clash, driveRoute, isFinished,
  jointsOf, lns, nextSlot, offset, panama, pathDistance, petra, pnp, postures, toSite, togetherSpeeds, toolPose, wagon, wayOut,
  type ArmId, type ArmJoints, type Brick, type Claim, type Pose2, type Pose3, type Site, type SitePlan, type Slot,
} from '@nm/site'

/** Pisa drives this far from the wall's centre line. */
export const LANE = 800
/** Petra and Panama park this far ahead of and behind Pisa. */
export const FOLLOW = 1840

// --- Moving a crane ---------------------------------------------------------

/** Highest thing standing around, so tools can pass over it. */
const skyline = (site: Site) => Math.max(0, ...Object.values(site.bricks).filter(b => !b.heldBy).map(b => b.pose.z + b.size.h))

/** Move some joints so that they all arrive together. */
const joints = (site: Site, arm: ArmId, to: Partial<ArmJoints>): SitePlan =>
  par(...togetherSpeeds(jointsOf(site, arm), to).map(m => cmd(Cmd.actuate(arm, m.joint, m.to, m.speed))))

/** Above the wagon and its legs. */
const OVER_DECK = 760

/**
 * Up, across, down to a posture, around the other crane. `goals` are postures
 * that will do, `then` is where the tool goes on to from there. If the other
 * crane is in the way, wait for it.
 */
const swingTo = (arm: ArmId, goals: (site: Site) => ArmJoints[] | string, then: Pose3[], tries = 60): SitePlan => {
  const again = !tries ? fail(`${arm} cannot get past the other crane`) : seq(
    // Each in the other's way? Then the mortar crane gives way.
    arm === lns && tries % 20 === 10 ? tuck(lns).recover(() => noop) : noop,
    sleep(ms(400)),
    dyn<Site, Cmd>(() => swingTo(arm, goals, then, tries - 1)),
  )
  return dyn<Site, Cmd>(site => {
    const to = goals(site)
    if (typeof to === 'string') return fail(to)
    const now = toolPose(site, arm), lift = jointsOf(site, arm).lift
    const low = Math.max(now.z, skyline(site) + 90, ...to.map(g => g.lift - lift + now.z))
    for (const z of [low, Math.max(low, OVER_DECK)]) {
      const cruise = Math.min(JOINT_LIMITS.lift.max, lift + z - now.z)
      if (!armRoute(site, arm, cruise, to, then)) continue
      return seq(
        joints(site, arm, { lift: cruise }),
        dyn<Site, Cmd>(s => {
          // The other crane may have moved meanwhile.
          const route = armRoute(s, arm, cruise, to, then)
          if (!route) return again
          const end = route.at(-1)!, goal = to.find(g => g.swing === end.swing && g.elbow === end.elbow)!
          return seq(
            ...route.map(({ lift: _, ...around }) => dyn<Site, Cmd>(s2 => joints(s2, arm, around))),
            dyn<Site, Cmd>(s2 => joints(s2, arm, { lift: goal.lift })),
          )
        }),
      )
    }
    return again
  })
}

/** Bring a tool to a point through the air: up, across, down. `then` is where it goes on to in a straight line. */
export const travel = (arm: ArmId, to: Pose3, ...then: Pose3[]): SitePlan =>
  swingTo(arm, site => postures(site.pisa.pose, arm, to, jointsOf(site, arm)), then)
    .retry(2).named(`${arm} travels to ${Math.round(to.x)}, ${Math.round(to.y)}`)

/** Fold a crane, out of the way of the other one and of the wall. */
export const tuck = (arm: ArmId): SitePlan =>
  dyn<Site, Cmd>(site => {
    const j = jointsOf(site, arm), { swing, elbow } = FOLDED[arm]
    if (Math.abs(j.swing - swing) + Math.abs(j.elbow - elbow) < 2) return noop
    return swingTo(arm, s => [{ ...jointsOf(s, arm), swing, elbow }], [], arm === lns ? 9 : 60).retry(2)
  }).named(`tuck ${arm}`)

// --- Standing in the right place --------------------------------------------

const reaches = (site: Site, at: Pose2, arm: ArmId, p: Pose3, margin: number) => {
  const m = offset(at, arm === pnp ? 300 : -300), d = Math.hypot(p.x - m.x, p.y - m.y)
  return d < MAX_REACH - margin && canWorkAt(site, at, arm, p, FOLDED[arm === pnp ? lns : pnp])
}

type Need = { arm: ArmId; at: Pose3 }
const turned = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180)

/**
 * A place beside the slot's wall from which every need can be met. The current one, if it will do.
 * `prefer` is how far ahead of the slot we would like to stand.
 */
const station = (site: Site, needs: Need[], slot: Slot, prefer: number): Pose2 | undefined => {
  const here = site.pisa.pose, heading = slot.pose.yaw
  if (turned(here.heading, heading) < 3 && needs.every(n => reaches(site, here, n.arm, n.at, 20))) return here
  for (let i = 0; i < 121; i++) {
    const { x, y } = offset(slot.pose, prefer + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 25, -LANE)
    if (needs.every(n => reaches(site, { x, y, heading }, n.arm, n.at, 50))) return { x, y, heading }
  }
}

const apart = (a: Pose2, b: Pose2) => Math.hypot(a.x - b.x, a.y - b.y)

type Robot = 'wagon' | 'petra' | 'panama'
type Helper = 'petra' | 'panama'
const poseOf = (site: Site, r: Robot) => (r === wagon ? site.pisa : site[r])?.pose
/** The ground the other robots stand on or are driving over. */
const claims = (site: Site, r: Robot): Claim[] =>
  [site.pisa, site.petra, site.panama].filter(m => m !== null && m.pose !== poseOf(site, r)).map(m => [m!.pose, m!.driving ?? m!.pose])

/** Where a helper belongs when Pisa stands at `at`: Petra ahead and facing it, Panama behind. */
const spotOf = (r: Helper, at: Pose2): Pose2 =>
  r === petra ? { ...offset(at, FOLLOW), heading: at.heading + 180 } : offset(at, -FOLLOW)

const along = (r: Robot, route: Pose2[]): SitePlan => seq(...route.map(p => cmd(Cmd.drive(r, p))))

/**
 * Drive around walls and other robots, one leg at a time, because the others
 * move too. If they block the way, wait; if that takes long, go somewhere else first.
 */
export const goTo = (r: Robot, to: (site: Site) => Pose2, waited = 0): SitePlan =>
  dyn<Site, Cmd>(site => {
    const here = poseOf(site, r)!, goal = to(site)
    if (apart(here, goal) < 30 && turned(here.heading, goal.heading) < 3) return noop
    const [leg] = driveRoute(site, here, goal, claims(site, r)) ?? []
    if (leg) return seq(cmd(Cmd.drive(r, leg)).recover(() => sleep(sec(2))), goTo(r, to))
    const aside = waited >= 5 ? wayOut(site, here, claims(site, r), [here, goal]) : null
    return aside ? seq(cmd(Cmd.drive(r, aside)).recover(() => sleep(sec(2))), goTo(r, to, -10)) : seq(sleep(sec(2)), goTo(r, to, waited + 1))
  })

/** Is a helper at its place beside Pisa standing at `at`? */
const inPlace = (site: Site, r: Helper, at = site.pisa.pose) =>
  apart(site[r]!.pose, spotOf(r, at)) < 60 && turned(site[r]!.pose.heading, spotOf(r, at).heading) < 5

/** Have a helper stand at its place beside Pisa. */
const bring = (r: Helper): SitePlan =>
  dyn<Site, Cmd>(site => {
    if (!site[r] || inPlace(site, r)) return noop
    return goTo(r, s => spotOf(r, s.pisa.pose)).named(`${r} follows`)
  })

/** Send a helper to the yard to be filled up, and have it come back. */
const restock = (r: Helper): SitePlan =>
  dyn<Site, Cmd>(site => {
    if (!site.yard) return fail(`${r} is empty, and there is no yard to fill it`)
    const place = r === petra ? site.yard.bricks : site.yard.mortar
    return seq(goTo(r, () => place), cmd(Cmd.restock(r)), bring(r))
  }).named(`restock ${r}`)

/** Drive Pisa to `at`. The helpers come along, or make way and follow later. */
const drivePisa = (at: Pose2): SitePlan =>
  dyn<Site, Cmd>(site => {
    const here = site.pisa.pose, helpers = ([petra, panama] as const).filter(r => site[r])
    const inLine = turned(here.heading, at.heading) < 3
    const direct = driveRoute(site, here, at, [])
    if (!direct) return fail('Pisa cannot get to where it has to stand')
    // Along one wall the three of them drive as a train.
    if (inLine && direct.length === 1 && helpers.every(r => inPlace(site, r)))
      return par(cmd(Cmd.drive(wagon, at)), ...helpers.map(r => cmd(Cmd.drive(r, spotOf(r, at)))))
    // Around a corner, whoever stands in the way goes first.
    const path = [here, ...direct]
    const blocker = helpers.find(r => pathDistance(site[r]!.pose, path) < 1440)
    if (!blocker) return along(wagon, direct)
    const pose = site[blocker]!.pose, others = claims(site, blocker), spot = spotOf(blocker, at)
    const free = pathDistance(spot, path) >= 1440 ? driveRoute(site, pose, spot, others) : null
    const aside = free ? null : wayOut(site, pose, others, path)
    const route = free ?? (aside && driveRoute(site, pose, aside, others))
    if (!route) return fail(`${blocker} is in Pisa's way and has nowhere to go`)
    return seq(along(blocker, route), drivePisa(at))
  })

/** Stand at `at` with the legs planted. */
export const standAt = (at: Pose2): SitePlan =>
  dyn<Site, Cmd>(site => {
    const arrived = apart(site.pisa.pose, at) < 25 && turned(site.pisa.pose.heading, at.heading) < 3
    const move = seq(par(tuck(pnp), tuck(lns)), cmd(Cmd.legs(false)), drivePisa(at))
    return seq(arrived ? noop : move, dyn<Site, Cmd>(s => (s.pisa.legs < 1 ? cmd(Cmd.legs(true)) : noop)))
  }).named(`stand at ${Math.round(at.x)}, ${Math.round(at.y)}`)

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
    travel(pnp, above, brick.pose),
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
    if (waiting && !fits(waiting, slot)) return seq(par(tuck(pnp), bring(petra)), pickUp(waiting), putAside)
    const half = slot.size.l < 150
    const bay = p.bays.findIndex(b => b.count > 0 && b.color === slot.color && !!b.half === half)
    if (!waiting && bay < 0) {
      if (!p.bays.some(b => b.color === slot.color && !!b.half === half)) return fail(`Petra carries no ${half ? 'half' : 'whole'} ${slot.color} bricks`)
      // Something else lies on the tray only if it was left there; it comes along.
      return seq(tuck(pnp), restock(petra), takeFromPetra(slot))
    }
    return seq(
      // While it waits, the crane should not be in the other one's way.
      inPlace(site, petra) ? noop : par(tuck(pnp), bring(petra)),
      par(waiting ? noop : cmd(Cmd.dispense(bay)), dyn<Site, Cmd>(s => {
        const tray = toSite(s.petra!.pose, PETRA.tray)
        const over = { ...tray, z: PETRA.tray.z + 120, yaw: s.petra!.pose.heading + PETRA.tray.yaw }
        return travel(pnp, over, { ...over, z: PETRA.tray.z })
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
  // Leave room for the jaws beside it.
  const { size } = site.bricks[held], room = { l: size.l + 40, w: size.w + 90, h: 1 }
  for (const across of [-600, -750, -900, -1050]) for (const ahead of [300, 0, 600, -250, 900, -500]) {
    const at = { ...offset(site.pisa.pose, ahead, across), z: 0, yaw: site.pisa.pose.heading }
    const taken = Object.values(site.bricks).some(b => !b.heldBy && clash({ pose: at, size: { ...room, h: 2000 } }, b))
    if (taken || !reaches(site, site.pisa.pose, pnp, at, 30)) continue
    const above = { ...at, z: 150 }
    return seq(travel(pnp, above, at), cmd(Cmd.line(pnp, at, 300)), cmd(Cmd.release()), cmd(Cmd.line(pnp, above, 400)))
  }
  return fail('No free ground to put this brick on')
}).named('put aside')

/** Hold a brick that fits the slot. */
export const holdBrickFor = (slot: Slot): SitePlan =>
  dyn<Site, Cmd>(site => {
    const id = site.pisa.pnp.holding
    if (id && fits(site.bricks[id], slot)) return noop
    if (id) return seq(putAside, holdBrickFor(slot))
    const loose = looseBricks(site, slot).find(b => reaches(site, site.pisa.pose, pnp, b.pose, 20))
    if (loose) return pickUp(loose)
    return site.petra ? takeFromPetra(slot) : fail(`No ${slot.color} brick of ${slot.size.l} mm within reach`)
  }).named('hold a brick')

// --- Mortar -----------------------------------------------------------------

/** Litres in a joint under a brick, plus a little to squeeze out. */
const bedVolume = (site: Site, slot: Slot) => ((slot.size.l * slot.size.w * site.wall.joint) / 1e6) * 1.15

/** Lumps in the joint under a slot, with how far along the brick they lie from its middle. */
const lumpsUnder = (site: Site, slot: Slot) => {
  const a = (slot.pose.yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), out: { volume: number; along: number; reach: number }[] = []
  for (const k in site.mortar) {
    const m = site.mortar[k]
    if (Math.abs(m.pose.z - (slot.pose.z - site.wall.joint)) >= 9) continue
    const dx = m.pose.x - slot.pose.x, dy = m.pose.y - slot.pose.y, along = c * dx + s * dy
    if (Math.abs(-s * dx + c * dy) < slot.size.w / 2 && Math.abs(along) < slot.size.l / 2) out.push({ volume: m.volume, along, reach: m.size.l / 2 })
  }
  return out
}

/** The part of the bed that still needs mortar, as fractions of the brick's length. */
const bareBed = (site: Site, slot: Slot): [from: number, to: number] | undefined => {
  const under = lumpsUnder(site, slot)
  if (under.reduce((v, m) => v + m.volume, 0) <= bedVolume(site, slot) * 0.6) return [0, 1]
  // It has to reach both sides of the middle, or the brick tips off.
  const reaches = (side: number) => under.some(m => m.along * side + m.reach > slot.size.l / 6)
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
    return seq(
      site.panama.mortar < litres && site.yard ? restock(panama) : bring(panama),
      dyn<Site, Cmd>(s => {
        const lip = toSite(s.panama!.pose, PANAMA.chute)
        const under = { ...lip, z: PANAMA.chute.z - HOPPER.inletAbove - 40, yaw: s.pisa.pose.heading }
        // The hopper is taller than the chute is high, so it slides in from the side.
        const before = offset(under, 200)
        return seq(
          travel(lns, before, under),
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
    const up = -j, half = slot.size.l / 2
    // A neighbour may belong to the wall around the corner.
    const sides = ([-1, 1] as const).filter(side => {
      const beside = { pose: offset(slot.pose, side * (half + j + 8)), size: { l: 8, w: 8, h: slot.size.h } }
      const n = site.wall.slots.find(s => s.course === slot.course && s !== slot && clash(s, beside))
      return n && brickIn(site, n)
    })
    const at = (k: number) => offset(slot.pose, (2 * k - 1) * (half - 12), 0, up + 24)
    const from = at(bare[0]), to = at(bare[1])
    return seq(
      ensureHopper(litres + 0.15),
      travel(lns, offset(from, 0, 0, 86), from, to),
      cmd(Cmd.line(lns, from, 300)),
      cmd(Cmd.vibrate(lns, true)),
      cmd(Cmd.extrude(to, litres)),
      ...sides.map(side => {
        const joint = (across: number) => offset(slot.pose, side * (half + j / 2), across, up + 62)
        return seq(
          cmd(Cmd.line(lns, joint(-36), 300)),
          cmd(Cmd.extrude(joint(36), 0.05, 120)),
        )
      }),
      cmd(Cmd.vibrate(lns, false)),
      dyn<Site, Cmd>(s => cmd(Cmd.line(lns, { ...toolPose(s, lns), z: slot.pose.z + up + 140 }, 400))),
    )
  }).named('lay mortar')

// --- The brick --------------------------------------------------------------

/** Press the held brick into its bed and let go. */
export const setBrick = (slot: Slot): SitePlan => {
  const above = (dz: number) => ({ ...slot.pose, z: slot.pose.z + dz })
  return dyn<Site, Cmd>(site => {
    const id = site.pisa.pnp.holding!
    return seq(
      travel(pnp, above(100), slot.pose),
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
    // The nozzle has to get to both ends of the brick.
    const end = slot.size.l / 2 + site.wall.joint
    const ends = [-end, end].map((d): Need => ({ arm: lns, at: offset(slot.pose, d) }))
    const place: Need[] = [{ arm: pnp, at: slot.pose }, ...(hasBed(site, slot) ? [] : ends)]
    const held = site.pisa.pnp.holding
    const ready = held !== null && fits(site.bricks[held], slot)
    // Standing a little ahead of the brick covers the ones that follow, too.
    const ahead = 300
    // Petra and Panama do not set off in the same instant, so that each sees where the other is going.
    // Panama comes even if the hopper is full: left behind, it would stand in Petra's way.
    const work = par<Site, Cmd>(seq(holdBrickFor(slot), tuck(pnp)), seq(sleep(ms(100)), bring(panama), layMortar(slot), tuck(lns)))
    // The brick can get lost on the way. Then look again.
    const set = dyn<Site, Cmd>(s => (s.pisa.pnp.holding ? setBrick(slot) : placeBrick(slot)))

    const obstacle = inTheWay(site, slot)
    const beside = obstacle && station(site, [{ arm: pnp, at: obstacle.pose }], slot, -300)
    if (obstacle && beside) return seq(standAt(beside), putAside, pickUp(obstacle), putAside, placeBrick(slot))

    const sources = ready || site.petra ? [undefined] : looseBricks(site, slot).slice(0, 12)
    if (!sources.length) return fail(`There is no loose ${slot.color} brick of ${slot.size.l} mm on the site`)
    for (const b of sources) {
      const at = station(site, b ? [...place, { arm: pnp, at: b.pose }] : place, slot, ahead)
      if (at) return seq(standAt(at), work, set)
    }
    // No single place will do: fetch first, then come back.
    const fetch = station(site, [{ arm: pnp, at: sources[0]!.pose }], slot, -300)
    const at = station(site, place, slot, ahead)
    if (!fetch || !at) return fail(`Pisa cannot get to ${slot.id}`)
    return seq(standAt(fetch), holdBrickFor(slot), dyn<Site, Cmd>(s => standAt(station(s, place, slot, ahead)!)), work, set)
  }).named(`place ${slot.id}`)

/** Keep placing the first missing brick, on whichever wall it is, until none is missing. */
export const buildWalls: SitePlan = seq<Site, Cmd>(
  while_(site => !isFinished(site), dyn(site => placeBrick(nextSlot(site)!))),
  par(tuck(pnp), tuck(lns)),
).named('build the walls')
