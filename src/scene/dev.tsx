/**
 * The viewport without the engine: a fake client animates a site.
 * `?t=12` freezes the clock at 12 s, `?many` adds 300 bricks and 800 lumps.
 * `?engine=05-whole-fleet.ts&speed=16` runs that workspace plan in the real engine instead.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PETRA, toSite } from '../core/robot.ts'
import { defineSite, fk, ik, jointsOf, wallSegment, toolPose, type ArmId, type Brick, type Pose3, type Site } from '../core/site.ts'
import { EngineClient, Store } from '../engine/client.ts'
import type { Frame, ToWorker } from '../engine/protocol.ts'
import { SiteView } from './SiteView.tsx'

const query = new URLSearchParams(location.search)
const frozen = query.has('t') ? Number(query.get('t')) : null
const many = query.has('many')

const wall = wallSegment({ from: { x: 0, y: 0 }, to: { x: many ? 6600 : 2640, y: 0 }, height: many ? 840 : 540, color: ({ course: c, index: i }) => c === 3 ? 'dark' : (i + c) % 7 === 0 ? 'buff' : 'red' })
const site: Site = defineSite({
  walls: [wall], pisa: { x: 900, y: -900, heading: 0 }, hopper: 8,
  depots: [{ at: { x: -600, y: -500 }, bricks: 16 }],
  petra: { pose: { x: 2600, y: -1500, heading: 160 }, bays: Array.from({ length: 8 }, (_, i) => ({ color: i === 2 ? 'dark' as const : i === 5 ? 'buff' as const : 'red' as const, count: 16 - i, half: i === 3 })) },
  panama: { pose: { x: -900, y: -1700, heading: 20 }, mortar: 60 },
})
site.pisa.legs = 1

const brick = (id: string, pose: Pose3, from: { size: Brick['size']; color: Brick['color'] }, heldBy: Brick['heldBy'] = null): Brick =>
  ({ id, pose, size: from.size, color: from.color, heldBy, vel: { x: 0, y: 0, z: 0 }, asleep: true })
const built = many ? 300 : 41
wall.slots.slice(0, built).forEach((s, i) => {
  site.bricks[`w-${i}`] = brick(`w-${i}`, s.pose, s)
  site.mortar[`b-${i}`] = { id: `b-${i}`, pose: { ...s.pose, z: s.pose.z - 10 }, size: { l: s.size.l + 6, w: 96, h: 10 }, volume: 0.2, bedded: true }
})
if (many) for (let i = 0; i < 500; i++) site.mortar[`x-${i}`] = { id: `x-${i}`, pose: { x: (i % 50) * 120, y: -300 - Math.floor(i / 50) * 40, z: 0, yaw: i * 20 }, size: { l: 50, w: 30, h: 15 }, volume: 0.02, bedded: false }
const next = wall.slots[built], after = wall.slots[built + 3]

let error = 0
const aim = (arm: ArmId, to: Pose3) => {
  const r = ik(site.pisa.pose, arm, to, jointsOf(site, arm), { keepElbow: true })
  if (!r.ok) return console.warn(r.reason)
  for (const k of ['lift', 'swing', 'elbow', 'wrist'] as const) site.pisa[arm].joints[k].pos = r.joints[k]
  const t = toolPose(site, arm)
  error = Math.max(error, Math.hypot(t.x - to.x, t.y - to.y, t.z - to.z))
}

function pose(t: number) {
  const dip = (1 + Math.cos(t * 0.8)) / 2
  site.time = t
  const at = { ...next.pose, x: next.pose.x - 250 * dip, z: next.pose.z + 260 * dip, yaw: 12 * dip }
  aim('pnp', at)
  site.pisa.pnp.jaw = 100
  site.pisa.pnp.holding = 'held'
  site.bricks.held = brick('held', fk(site.pisa.pose, 'pnp', jointsOf(site, 'pnp')).tool, next, 'pnp')
  const run = (t * 0.25) % 1
  aim('lns', { ...after.pose, x: 300 + run * 500, z: next.pose.z + 20 })
  site.pisa.lns.flow = 0.1
  site.pisa.lns.vibrating = true
  for (let i = 0; i < 14; i++) {
    const id = `bead-${i}`
    if (i / 13 > run) delete site.mortar[id]
    else site.mortar[id] = { id, pose: { x: 300 + (i / 13) * 500, y: 0, z: next.pose.z - 10, yaw: i * 9 }, size: { l: 52, w: 58, h: 26 }, volume: 0.05, bedded: false }
  }
  const q = (t * 0.2) % 1.25, tray = PETRA.tray, p = site.petra!
  p.dispense = q < 1 ? { bay: 5, progress: q } : null
  if (q >= 1) site.bricks.tray = { ...brick('tray', { ...toSite(p.pose, tray), z: tray.z, yaw: p.pose.heading + tray.yaw }, wall.slots[0], 'petra'), color: 'buff' }
  else delete site.bricks.tray
  const m = site.panama!
  m.pose.x = -900 + 300 * Math.sin(t * 0.5) * Math.cos(20 * Math.PI / 180)
  m.pose.y = -1700 + 300 * Math.sin(t * 0.5) * Math.sin(20 * Math.PI / 180)
  m.paddle = (t * 90) % 360
  m.pouring = t % 6 > 3
}

const frame = new Store<Frame | null>(null)
let tick = 0, shove = 0
const send = (m: ToWorker) => {
  console.log('send', JSON.stringify(m))
  if (m.type === 'remove-brick') delete site.bricks[m.brick]
  if (m.type === 'knock') {
    const b = site.bricks[m.brick]
    b.pose = { ...b.pose, x: b.pose.x + m.impulse.x * 0.1, y: b.pose.y + m.impulse.y * 0.1, yaw: b.pose.yaw + 10 * ++shove }
  }
}
const step = () => {
  tick++
  pose(frozen ?? tick / 30)
  frame.set({ tick, lastTick: tick, firstTick: 0, status: 'running', lastStatus: 'running', runId: 1, speed: 1, simulating: false, world: structuredClone(site), active: [] })
}
let client: Pick<EngineClient, 'frame' | 'send'> = { frame, send }
const entry = query.get('engine')
if (entry) {
  const raw = import.meta.glob<string>('/workspace/**/*.ts', { query: '?raw', import: 'default', eager: true })
  const files = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.replace('/workspace/', ''), v]))
  const real = client = new EngineClient()
  real.buildError.subscribe(() => console.log('build error', JSON.stringify(real.buildError.get())))
  real.send({ type: 'run', files, entry, mode: 'fresh' })
  real.send({ type: 'speed', value: Number(query.get('speed') ?? 1) })
} else {
  step()
  setInterval(step, 1000 / 30)
}
Object.assign(window, { harness: { site, client, error: () => error } })

createRoot(document.getElementById('root')!).render(<StrictMode><SiteView client={client} /></StrictMode>)
