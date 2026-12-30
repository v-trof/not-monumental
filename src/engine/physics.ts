/**
 * A deliberately primitive physics engine. Bricks are boxes that only turn
 * about the vertical axis. They fall, rest on each other, slide off when
 * their centre is unsupported, and push each other out of the way. Mortar
 * lumps keep their volume: squash one and it spreads.
 */
import type { Brick, Mortar, Pose2, Pose3, Site, Size } from '../core/site.ts'
import { WAGON } from '../core/robot.ts'
import { inside, overlap, rect, type Rect } from '../core/geometry.ts'

const G = 9810
/** Overlaps smaller than this are contact, not collision. */
const SLOP = 0.5
const rad = Math.PI / 180

/** Mutable copy of the world for one tick. Untouched entities stay shared with the previous tick. */
export class Draft {
  readonly w: Site
  readonly before: Site
  private ownBricks = false
  private ownMortar = false
  /** Ids of everything that was touched this tick. */
  readonly fresh = new Set<string>()
  /** Bricks that came to rest this tick. */
  readonly rested: string[] = []
  /** Something moved, so what rested on it must be checked. */
  disturbed = false

  constructor(prev: Site) {
    this.before = prev
    this.w = { ...prev, pisa: structuredClone(prev.pisa), petra: prev.petra && { ...prev.petra }, panama: prev.panama && { ...prev.panama } }
  }
  brick(id: string): Brick {
    if (!this.ownBricks) {
      this.w.bricks = { ...this.w.bricks }
      this.ownBricks = true
    }
    if (!this.fresh.has(id)) {
      const b = this.w.bricks[id]
      this.w.bricks[id] = { ...b, pose: { ...b.pose }, vel: { ...b.vel } }
      this.fresh.add(id)
    }
    return this.w.bricks[id]
  }
  putBrick(b: Brick) {
    if (!this.ownBricks) {
      this.w.bricks = { ...this.w.bricks }
      this.ownBricks = true
    }
    this.w.bricks[b.id] = b
    this.fresh.add(b.id)
  }
  lump(id: string): Mortar {
    if (!this.ownMortar) {
      this.w.mortar = { ...this.w.mortar }
      this.ownMortar = true
    }
    if (!this.fresh.has(id)) {
      const m = this.w.mortar[id]
      this.w.mortar[id] = { ...m, pose: { ...m.pose }, size: { ...m.size } }
      this.fresh.add(id)
    }
    return this.w.mortar[id]
  }
  putLump(m: Mortar) {
    if (!this.ownMortar) {
      this.w.mortar = { ...this.w.mortar }
      this.ownMortar = true
    }
    this.w.mortar[m.id] = m
    this.fresh.add(m.id)
  }
  dropLump(id: string) {
    this.lump(id)
    delete this.w.mortar[id]
  }
  id(prefix: string) {
    return `${prefix}-${String(this.w.nextId++).padStart(3, '0')}`
  }
}

export const machineRect = (p: Pose2): Rect => ({ x: p.x, y: p.y, yaw: p.heading, l: WAGON.length, w: WAGON.width })

const top = (o: { pose: Pose3; size: Size }) => o.pose.z + o.size.h

/** Certainly apart: a cheap test before looking closely. Nothing on a site is longer than this. */
const FAR = 320
const far = (a: { pose: Pose3 }, b: { pose: Pose3 }) => Math.abs(a.pose.x - b.pose.x) > FAR || Math.abs(a.pose.y - b.pose.y) > FAR

/** Wake bricks resting on or touching the given box. */
function wakeAbove(d: Draft, b: { id?: string; pose: Pose3; size: Size }) {
  const r = rect(b)
  for (const k in d.w.bricks) {
    const o = d.w.bricks[k]
    if (!o.asleep || o.heldBy || o.id === b.id || far(o, b)) continue
    if (o.pose.z < b.pose.z + 1 || o.pose.z > top(b) + 25) continue
    if (overlap(rect(o), r)) d.brick(k).asleep = false
  }
}

/** Height of whatever lies under a footprint, and how it is spread. */
function support(d: Draft, b: Brick, from: number) {
  const r = rect(b)
  const under: { z: number; r: Rect | null }[] = [{ z: 0, r: null }]
  let z = 0, away = { nx: 0, ny: 0 }
  for (const k in d.w.bricks) {
    const o = d.w.bricks[k]
    if (o.id === b.id || o.heldBy || far(o, b)) continue
    const t = top(o)
    if (t > from + 12 || t <= z - 3) continue
    const hit = overlap(r, rect(o))
    if (!hit || hit.depth < 2) continue
    under.push({ z: t, r: rect(o) })
    if (t > z) away = hit
    z = Math.max(z, t)
  }
  for (const k in d.w.mortar) {
    const m = d.w.mortar[k]
    if (far(m, b)) continue
    const t = top(m)
    if (t > from + 6 || t <= z - 3) continue
    const hit = overlap(r, rect(m))
    if (!hit || hit.depth < 2) continue
    under.push({ z: t, r: rect(m) })
    if (t > z) away = hit
    z = Math.max(z, t)
  }
  // Which parts of the footprint are carried at (about) that height?
  const c = Math.cos(r.yaw * rad), s = Math.sin(r.yaw * rad)
  let n = 0, sx = 0, sy = 0
  const seen = [false, false, false, false]
  for (let i = -3; i <= 3; i++) for (let j = -1; j <= 1; j++) {
    const lx = (i / 3) * r.l * 0.48, ly = j * r.w * 0.48
    const x = r.x + c * lx - s * ly, y = r.y + s * lx + c * ly
    if (!under.some(u => u.z >= z - 3 && (!u.r || inside(u.r, x, y)))) continue
    n++; sx += lx; sy += ly
    if (i <= 0) seen[0] = true
    if (i >= 0) seen[1] = true
    if (j <= 0) seen[2] = true
    if (j >= 0) seen[3] = true
  }
  const stable = seen.every(Boolean)
  // Hanging on by less than the points checked: straight off whatever it hangs on.
  if (!n) return { z, stable: z === 0, slip: { x: away.nx, y: away.ny } }
  // Slide away from the side that is carried.
  const len = Math.hypot(sx, sy) || 1
  const lx = -sx / len, ly = -sy / len
  return { z, stable: z === 0 || stable, slip: { x: c * lx - s * ly, y: s * lx + c * ly } }
}

/** A lump's shape after being pressed to height `h`: volume is kept and mostly spreads sideways. */
export function squash(m: Mortar, h: number) {
  const area = (m.volume * 1e6) / h
  // (l + a)(w + 4a) = area
  const { l, w } = m.size
  const B = 4 * l + w, C = l * w - area
  const a = Math.max(0, (-B + Math.sqrt(Math.max(0, B * B - 16 * C))) / 8)
  m.size = { l: l + a, w: w + 4 * a, h }
}

const SQUARE = 400
const lumpSquares = new WeakMap<Site['mortar'], Map<string, string[]>>()
/** Ids of the lumps around a point. Mortar changes far less often than bricks move, so this is worth looking up. */
function lumpsNear(mortar: Site['mortar'], x: number, y: number): string[] {
  let map = lumpSquares.get(mortar)
  if (!map) {
    map = new Map()
    for (const k in mortar) {
      const p = mortar[k].pose, q = `${Math.floor(p.x / SQUARE)} ${Math.floor(p.y / SQUARE)}`, list = map.get(q)
      if (list) list.push(k)
      else map.set(q, [k])
    }
    lumpSquares.set(mortar, map)
  }
  const out: string[] = [], i = Math.floor(x / SQUARE), j = Math.floor(y / SQUARE)
  for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) out.push(...(map.get(`${a} ${b}`) ?? []))
  return out
}

/** Mortar yields to a brick: from above it is squashed, from the side it is squeezed up. */
function pressMortar(d: Draft, b: Brick, vibrating: boolean) {
  const r = rect(b)
  // What was laid this very tick is not in the way of a brick yet.
  for (const k of lumpsNear(d.before.mortar, b.pose.x, b.pose.y)) {
    const m = d.w.mortar[k]
    if (!m || far(m, b) || top(m) <= b.pose.z + 0.2 || m.pose.z >= top(b)) continue
    const hit = overlap(rect(m), r)
    if (!hit || hit.depth < 1) continue
    const room = b.pose.z - m.pose.z
    const centred = inside(r, m.pose.x, m.pose.y)
    if (centred && room >= 2) {
      const l = d.lump(k)
      squash(l, vibrating ? room : Math.max(room, l.size.h * 0.7))
      l.bedded = true
    } else if (centred) {
      // No room below: it is pushed out from under the brick.
      const l = d.lump(k)
      l.pose.x += hit.nx * (hit.depth + 1)
      l.pose.y += hit.ny * (hit.depth + 1)
      d.disturbed = true
    } else {
      const l = d.lump(k)
      const c = Math.cos(l.pose.yaw * rad), s = Math.sin(l.pose.yaw * rad)
      const along = Math.abs(hit.nx * c + hit.ny * s) > 0.7
      const side = along ? l.size.l : l.size.w
      const next = Math.max(4, side - hit.depth)
      l.pose.x += (hit.nx * hit.depth) / 2
      l.pose.y += (hit.ny * hit.depth) / 2
      if (along) l.size.l = next
      else l.size.w = next
      // It rises up to the brick's top, then bulges out of the joint.
      const h = (l.volume * 1e6) / (l.size.l * l.size.w)
      l.size.h = Math.min(h, Math.max(l.size.h, top(b) - l.pose.z))
      const other = (l.volume * 1e6) / (next * l.size.h)
      if (along) l.size.w = Math.min(other, b.size.w + 20)
      else l.size.l = Math.min(other, b.size.w + 20)
      l.bedded = true
    }
  }
}

/** Would the held brick be forced into stiff mortar? Mortar only flows when shaken. */
export function stiffMortar(w: Site, b: Brick): boolean {
  const r = rect(b)
  for (const k in w.mortar) {
    const m = w.mortar[k]
    if (m.bedded || far(m, b) || top(m) <= b.pose.z + 6 || m.pose.z >= b.pose.z) continue
    if (inside(r, m.pose.x, m.pose.y)) return true
  }
  return false
}

const mass = (b: Brick, w: Site) => {
  if (b.heldBy) return Infinity
  // Bedded in mortar: it takes more to move it.
  if (b.asleep) for (const k in w.mortar) {
    const m = w.mortar[k]
    if (m.bedded && !far(m, b) && Math.abs(top(m) - b.pose.z) < 3 && inside(rect(b), m.pose.x, m.pose.y)) return 6
  }
  return 1
}

function push(d: Draft, id: string, x: number, y: number, dt: number) {
  const b = d.brick(id)
  if (b.asleep) wakeAbove(d, b)
  b.pose.x += x
  b.pose.y += y
  // Keep a little of the shove, so a hard hit carries on.
  const k = 0.25 / dt, cap = 900
  b.vel.x = Math.max(-cap, Math.min(cap, b.vel.x + x * k))
  b.vel.y = Math.max(-cap, Math.min(cap, b.vel.y + y * k))
  b.asleep = false
  d.disturbed = true
}

function collide(d: Draft, movers: string[], dt: number) {
  const queue = [...movers]
  const seen = new Set(queue)
  for (let n = 0; n < queue.length && n < 60; n++) {
    const id = queue[n]
    for (const k in d.w.bricks) {
      const a = d.w.bricks[id], b = d.w.bricks[k]
      if (k === id || (a.heldBy && b.heldBy) || far(a, b)) continue
      const dz = Math.min(top(a), top(b)) - Math.max(a.pose.z, b.pose.z)
      if (dz <= 3) continue
      const hit = overlap(rect(a), rect(b))
      if (!hit || hit.depth <= SLOP) continue
      const ma = mass(a, d.w), mb = mass(b, d.w)
      // A falling brick that barely sank into another is lifted out instead.
      if (!a.heldBy && !b.heldBy && dz < hit.depth && dz < 20) {
        const up = a.pose.z > b.pose.z ? id : k
        d.brick(up).pose.z += dz
        d.brick(up).vel.z = 0
        continue
      }
      const share = ma === Infinity ? 0 : mb === Infinity ? 1 : mb / (ma + mb)
      if (share > 0) push(d, id, hit.nx * hit.depth * share, hit.ny * hit.depth * share, dt)
      if (share < 1) {
        push(d, k, -hit.nx * hit.depth * (1 - share), -hit.ny * hit.depth * (1 - share), dt)
        if (!seen.has(k)) {
          seen.add(k)
          queue.push(k)
        }
      }
    }
  }
}

/** Once a brick lies still, the lumps in the joint under it are one bed. */
function joinBed(d: Draft, b: Brick) {
  const r = rect(b), c = Math.cos(r.yaw * rad), s = Math.sin(r.yaw * rad)
  const bed: Mortar[] = []
  for (const k in d.w.mortar) {
    const m = d.w.mortar[k]
    if (m.bedded && Math.abs(top(m) - b.pose.z) < 3 && inside(r, m.pose.x, m.pose.y)) bed.push(m)
  }
  if (bed.length < 2) return
  let from = Infinity, to = -Infinity, across = 0, volume = 0
  for (const m of bed) {
    const dx = m.pose.x - r.x, dy = m.pose.y - r.y, at = c * dx + s * dy, half = stretch(m, r.yaw) / 2
    from = Math.min(from, at - half); to = Math.max(to, at + half)
    across += (-s * dx + c * dy) * m.volume
    volume += m.volume
  }
  from = Math.max(from, -r.l / 2); to = Math.min(to, r.l / 2)
  const l = to - from, mid = (from + to) / 2, off = across / volume, h = b.pose.z - bed[0].pose.z
  if (l < 10 || h < 1) return
  const one = d.lump(bed[0].id)
  for (const m of bed.slice(1)) d.dropLump(m.id)
  one.volume = volume
  one.pose = { x: r.x + c * mid - s * off, y: r.y + s * mid + c * off, z: bed[0].pose.z, yaw: r.yaw }
  one.size = { l, w: (volume * 1e6) / (l * h), h }
}
/** How far a lump stretches in a direction. */
const stretch = (m: Mortar, yaw: number) => {
  const a = (m.pose.yaw - yaw) * rad
  return Math.abs(Math.cos(a)) * m.size.l + Math.abs(Math.sin(a)) * m.size.w
}

/** Let mortar drop onto whatever is under it now. */
function settleMortar(d: Draft) {
  // Bricks by the square of ground they are on: a lump lies on one in its own square or the next.
  const squares = new Map<number, Brick[]>(), at = (x: number, y: number) => Math.floor(x / 250) * 100_003 + Math.floor(y / 250)
  for (const j in d.w.bricks) {
    const b = d.w.bricks[j], q = at(b.pose.x, b.pose.y), list = squares.get(q)
    if (b.heldBy) continue
    if (list) list.push(b)
    else squares.set(q, [b])
  }
  for (const k in d.w.mortar) {
    const m = d.w.mortar[k], { x, y } = m.pose
    let z = 0
    for (const q of new Set([at(x - 125, y - 125), at(x + 125, y - 125), at(x - 125, y + 125), at(x + 125, y + 125)])) for (const b of squares.get(q) ?? []) {
      const t = top(b)
      if (t <= m.pose.z + 6 && t > z && inside(rect(b), x, y)) z = t
    }
    if (m.pose.z > z + 0.5) {
      const l = d.lump(k)
      l.pose.z = Math.max(z, l.pose.z - 60)
    }
  }
}

/** Height a drop of mortar lands at. */
export function surfaceAt(w: Site, x: number, y: number, below: number): number {
  let z = 0
  for (const k in w.bricks) {
    const b = w.bricks[k]
    if (!b.heldBy && top(b) <= below + 5 && top(b) > z && inside(rect(b), x, y)) z = top(b)
  }
  return z
}

const awake = new WeakMap<Site['bricks'], string[]>()
/** Ids of the bricks that are held by Pisa or not at rest. Most never move again, so do not look at them all each tick. */
function restless(d: Draft): string[] {
  const { bricks } = d.w, before = awake.get(d.before.bricks)
  const ids = before ? [...new Set([...before, ...d.fresh])] : Object.keys(bricks)
  // Always in the same order, so that recomputing history gives the same result.
  return ids.filter(k => bricks[k] && (bricks[k].heldBy ? bricks[k].heldBy === 'pnp' : !bricks[k].asleep)).sort()
}

export function physics(d: Draft, dt: number, movingMachines: Pose2[]) {
  // Held bricks push mortar and other bricks.
  const movers = restless(d)
  for (const k of movers) if (d.w.bricks[k].heldBy) pressMortar(d, d.w.bricks[k], d.w.pisa.pnp.vibrating)
  // Wagons shove whatever is on the ground.
  for (const m of movingMachines) {
    const r = machineRect(m)
    for (const k in d.w.bricks) {
      const b = d.w.bricks[k]
      if (b.heldBy || b.pose.z > WAGON.deckZ) continue
      const hit = overlap(rect(b), r)
      if (hit) push(d, k, hit.nx * hit.depth, hit.ny * hit.depth, dt)
    }
  }
  // Mortar that lost its brick must not hold up the one above.
  if (movers.some(k => !d.w.bricks[k].heldBy)) settleMortar(d)
  for (const k of movers) {
    if (d.w.bricks[k].heldBy) continue
    const b = d.brick(k)
    b.vel.z -= G * dt
    const from = b.pose.z
    b.pose.x += b.vel.x * dt
    b.pose.y += b.vel.y * dt
    let z = b.pose.z + b.vel.z * dt
    const s = support(d, b, from)
    if (z <= s.z) {
      z = s.z
      b.vel.z = 0
      if (!s.stable) {
        b.vel.x += s.slip.x * 1500 * dt
        b.vel.y += s.slip.y * 1500 * dt
        d.disturbed = true
      } else {
        const v = Math.hypot(b.vel.x, b.vel.y), f = Math.max(0, v - 6000 * dt) / (v || 1)
        b.vel.x *= f
        b.vel.y *= f
        if (v < 5) {
          b.vel = { x: 0, y: 0, z: 0 }
          b.asleep = true
          joinBed(d, b)
          d.rested.push(k)
        }
      }
    }
    if (Math.abs(z - from) > 0.5) released(d, b)
    b.pose.z = z
  }
  collide(d, movers, dt)
  // Bricks that lean on each other push back and forth for ever without getting anywhere: they are wedged.
  for (const k of movers) {
    const b = d.w.bricks[k], was = d.before.bricks[k]
    if (b.heldBy || b.asleep || !was || was.asleep || was.heldBy) continue
    if (Math.abs(b.pose.x - was.pose.x) + Math.abs(b.pose.y - was.pose.y) + Math.abs(b.pose.z - was.pose.z) > 0.1) continue
    const mine = d.brick(k)
    mine.vel = { x: 0, y: 0, z: 0 }
    mine.asleep = true
    joinBed(d, mine)
    d.rested.push(k)
  }
  if (d.disturbed) settleMortar(d)
  awake.set(d.w.bricks, restless(d))
}

/** Call when a brick leaves its place, so what it carried falls. */
export const released = (d: Draft, b: Brick) => {
  wakeAbove(d, b)
  d.disturbed = true
}

