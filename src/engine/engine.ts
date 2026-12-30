/**
 * Runs a plan against the simulator and remembers everything.
 *
 * A `State` is immutable and complete, so going back in time is picking an
 * older one, and continuing from there is just ticking again. Old states are
 * thinned out to one per second, or fewer if there are very many; the ones
 * between are recomputed on demand,
 * which works because a tick is a pure function of the state before it.
 */
import type { Loc } from '../core/plan.ts'
import { cmdText, defineSite, isPlaced, jointsOf, selfTouch, toMachine, toSite, wallSegment, wrap, type Cmd, type Pose2, type Site } from '../core/site.ts'
import { activeLocs, cancel, Interrupt, start, step, type AnyPlan, type Ctx, type Exec } from './interp.ts'
import { Draft, released } from './physics.ts'
import type { Built } from './build.ts'
import type { Frame, Limits, LogEntry, PlanNodeView, RunMode, RunStatus, TimelineMark } from './protocol.ts'
import { halt, send, settling, TICK, tick, uses, type Active } from './sim.ts'

type State = {
  readonly tick: number
  readonly world: Site
  readonly exec: Exec | null
  readonly active: readonly Active[]
  readonly nextCmd: number
  readonly status: RunStatus
  readonly message?: string
  readonly runId: number
  /** Cannot be recomputed from the state before it: something outside the plan happened. */
  readonly keep: boolean
}

const RECENT = 1800
const KEYFRAME = 30
/** Old states to keep. With more, they are spaced further apart. */
const KEEP = 3000
const BUDGET = 20_000
/** Levels of the tree that are shown. Browsers cannot send much deeper ones between threads. */
const MAX_DEPTH = 200

export class Engine {
  private states: State[]
  private cur: State
  private log: LogEntry[] = []
  private logById = new Map<number, LogEntry>()
  private marks: TimelineMark[] = []
  private breakpoints: Loc[] = []
  /** Breakpoints this tick already stopped at; they do not stop us again when we continue. */
  private passing: Loc[] = []
  private expanded = new Set<string>()
  private pristine = true
  private ticking = 0
  private spacing = KEYFRAME
  private lastBrick = 0
  /** First log entry that changed since the log was last sent. */
  private logFrom = 0
  speed = 1
  private going = false
  /** Set while simulating as fast as possible, until the plan ends or a limit is reached. */
  sim: { from: number; limits: Limits } | null = null
  /** Bumped when log, tree or marks may have changed. */
  version = 0

  get playing() { return this.going }
  set playing(on: boolean) {
    this.going = on
    if (!on) this.sim = null
  }

  constructor() {
    const world = defineSite({ walls: [wallSegment({ from: { x: 0, y: 0 }, to: { x: 1100, y: 0 }, height: 240 })], depots: [{ at: { x: 500, y: -1500 }, bricks: 24 }] })
    this.cur = { tick: 0, world, exec: null, active: [], nextCmd: 1, status: 'idle', runId: 0, keep: true }
    this.states = [this.cur]
  }

  // --- Loading plans ---

  preview(b: Built) {
    if (!this.pristine || !b.site) return
    this.replace({ ...this.cur, world: b.site })
  }

  run(b: Built, mode: RunMode, paused = false) {
    this.stop()
    let world = this.cur.world
    const own = b.site
    if (own && (mode === 'fresh' || this.pristine)) {
      this.swapWorld(own)
      world = this.cur.world
    }
    // Reality stays; the goal and any machine that was not there yet are new.
    // Those arrive in their place relative to Pisa, which may have driven to where they would stand.
    else if (own) {
      const beside = <M extends { pose: Pose2 }>(m: M | null) => m && {
        ...m, pose: { ...toSite(world.pisa.pose, toMachine(own.pisa.pose, m.pose)), heading: wrap(m.pose.heading + world.pisa.pose.heading - own.pisa.pose.heading) },
      }
      world = { ...world, wall: own.wall, yard: own.yard ?? world.yard, petra: world.petra ?? beside(own.petra), panama: world.panama ?? beside(own.panama) }
    }
    world = halt(world)
    this.pristine = false
    const runId = this.cur.runId + 1
    this.passing = []
    this.expanded.clear()
    this.marks.push({ tick: this.cur.tick, kind: 'run', label: `Run ${runId}` })
    this.replace({
      ...this.cur, world, runId, active: [], message: undefined, status: paused ? 'paused' : 'running',
      exec: start(b.plan, '0', this.cur.tick * TICK),
    })
    this.playing = !paused
  }

  // --- Controls ---

  pause() {
    this.playing = false
    if (this.cur.status === 'running') this.replace({ ...this.cur, status: 'paused' })
  }

  resume() {
    const { exec, status } = this.cur
    if (!exec || (exec.status !== 'running' && exec.status !== 'pending')) return
    if (status === 'stopped') return
    this.branch()
    this.replace({ ...this.cur, status: 'running', message: undefined })
    this.playing = true
  }

  /** Run on from the latest moment, as fast as possible, until the plan ends or one of the limits is reached. */
  simulate(limits: Limits) {
    if (this.past) this.seek(this.lastTick)
    this.resume()
    if (this.playing) this.sim = { from: this.cur.tick, limits }
  }

  private checkLimits() {
    if (!this.sim) return
    const { from, limits } = this.sim, t = this.cur.tick, hours = (n: number) => (n * TICK) / 3600
    const over = hours(t - from) >= limits.hours ? `Simulated ${limits.hours} h, the most allowed`
      : hours(t - Math.max(from, this.lastBrick)) >= limits.idleHours ? `No brick placed for ${limits.idleHours} h` : undefined
    if (!over) return
    this.playing = false
    this.replace({ ...this.cur, status: 'paused', message: over })
  }

  stop() {
    this.branch()
    const c = this.cur
    this.playing = false
    if (!c.exec || (c.status !== 'running' && c.status !== 'paused')) return
    const now = c.tick * TICK
    const exec = cancel(c.exec, { now, cancel: id => this.closeLog(id, 'cancelled') })
    this.replace({ ...c, exec, world: halt(c.world), active: [], status: 'stopped', message: undefined })
  }

  seek(t: number) {
    this.playing = false
    const last = this.states.at(-1)!
    if (last.status === 'running') this.states[this.states.length - 1] = { ...last, status: 'paused' }
    this.passing = []
    this.cur = this.at(Math.max(this.states[0].tick, Math.min(last.tick, Math.round(t))))
    this.version++
  }

  stepCommand(dir: 1 | -1) {
    this.playing = false
    const from = this.cur.tick
    if (dir < 0) {
      const e = this.log.findLast(l => l.tick < from)
      return this.seek(e?.tick ?? this.states[0].tick)
    }
    if (this.past) return this.seek(this.log.find(l => l.tick > from)?.tick ?? this.lastTick)
    this.resume()
    this.playing = false
    // Run to just before the next command starts.
    for (let i = 0; i < 30 * 600 && this.cur.status === 'running'; i++) {
      this.advance()
      const l = this.log.at(-1)
      if (l && l.tick > from && l.tick === this.cur.tick - 1) {
        this.cur = this.at(l.tick)
        this.branch()
        break
      }
    }
    if (this.cur.status === 'running') this.replace({ ...this.cur, status: 'paused' })
  }

  setBreakpoints(list: Loc[]) {
    this.breakpoints = list
  }

  expand(ids: string[]) {
    this.expanded = new Set(ids)
    this.version++
  }

  // --- Meddling with the world ---

  resetWorld(site: Site) {
    this.stop()
    this.branch()
    this.swapWorld(site)
    this.replace({ ...this.cur, exec: null, active: [], status: 'idle', message: undefined })
  }

  /** A different site from the next tick on, so the old one stays in history. */
  private swapWorld(site: Site) {
    const tick = this.cur.tick + (this.pristine ? 0 : 1)
    const next = { ...this.cur, tick, world: { ...site, time: tick * TICK }, keep: true }
    if (this.pristine) this.replace(next)
    else this.push(next)
  }

  meddle(f: (d: Draft) => void) {
    this.branch()
    const d = new Draft(this.cur.world)
    f(d)
    this.pristine = false
    this.replace({ ...this.cur, world: d.w })
  }

  knock(id: string, v: { x: number; y: number; z: number }) {
    if (!this.cur.world.bricks[id] || this.cur.world.bricks[id].heldBy) return
    this.meddle(d => {
      const b = d.brick(id)
      released(d, b)
      b.vel = { ...v }
      b.asleep = false
      b.pose.z += 1
    })
  }

  removeBrick(id: string) {
    this.meddle(d => {
      const b = d.w.bricks[id]
      if (!b) return
      released(d, b)
      if (d.w.pisa.pnp.holding === id) d.w.pisa.pnp.holding = null
      if (d.w.petra?.tray === id) d.w.petra.tray = null
      d.brick(id)
      delete d.w.bricks[id]
    })
  }

  edit(path: (string | number)[], value: unknown) {
    const set = (o: any, i: number): any => {
      if (i === path.length) return value
      const c = Array.isArray(o) ? [...o] : { ...o }
      c[path[i]] = set(o?.[path[i]], i + 1)
      return c
    }
    let from = this.cur.world
    const moved = path[0] === 'bricks' && from.bricks[path[1]]
    if (moved && !moved.heldBy) {
      const d = new Draft(from)
      released(d, moved)
      from = d.w
    }
    let world: Site = set(from, 0)
    // A joint moved by hand stays there.
    const [a, arm, js, j, leaf] = path as string[]
    if (a === 'pisa' && js === 'joints' && leaf === 'pos') {
      const crane = (world.pisa as any)[arm]
      world = { ...world, pisa: { ...world.pisa, [arm]: { ...crane, joints: { ...crane.joints, [j]: { pos: value, target: value, vel: 0 } } } } }
    }
    if (a === 'pisa') {
      const depth = (w: Site) => selfTouch({ pnp: jointsOf(w, 'pnp'), lns: jointsOf(w, 'lns') })?.depth ?? 0
      // Pisa cannot be put into itself.
      if (depth(world) > depth(from) + 1e-6) return void this.version++
    }
    this.branch()
    if (a === 'bricks' && world.bricks[arm]) world.bricks[arm] = { ...world.bricks[arm], asleep: false }
    this.pristine = false
    this.replace({ ...this.cur, world })
  }

  // --- Time ---

  get lastTick() { return this.states.at(-1)!.tick }
  get past() { return this.cur.tick < this.lastTick }
  get state() { return this.cur }
  get world() { return this.cur.world }
  /** Is there anything to simulate? Loose bricks fall even when no plan runs. */
  get live() { return this.playing || (!this.past && this.cur.status !== 'running' && settling(this.cur.world)) }

  /** One tick forward from the present. */
  advance() {
    const c = this.cur
    if (c.status !== 'running') {
      if (!settling(c.world)) return
      let { world } = tick(halt(c.world), [], c.tick * TICK)
      // The robots are on hold too, and carry on from here.
      if (c.status === 'paused') world = { ...world, pisa: c.world.pisa, petra: c.world.petra, panama: c.world.panama }
      this.push({ ...c, tick: c.tick + 1, world, keep: true })
      return
    }
    try {
      this.push(this.next(c, true))
    } catch (e) {
      if (!(e instanceof Interrupt)) return this.crash(c, e)
      this.passing.push(e.loc)
      this.playing = false
      this.replace({ ...c, status: 'paused', message: `Breakpoint at ${e.loc.file}:${e.loc.line}` })
    }
    const n = this.cur
    if (n.status !== 'running') this.playing = false
    else this.checkLimits()
  }

  /** Something in the plan broke the simulator itself. That fails the plan; it must not stop the clock. */
  private crash(c: State, e: unknown) {
    const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    const tick = c.tick + 1, time = tick * TICK
    for (const a of c.active) this.closeLog(a.id, 'cancelled')
    this.marks.push({ tick, kind: 'fail', label: message })
    this.openLog({ id: -tick, runId: c.runId, time: c.tick * TICK, tick: c.tick, endedAt: time, machine: 'plan', text: 'plan failed', status: 'failed', error: message })
    this.playing = false
    this.push({
      ...c, tick, world: { ...halt(c.world), time }, active: [], status: 'failed', message, keep: true,
      exec: c.exec && { ...c.exec, kids: [], status: 'failed', error: message, endedAt: time },
    })
  }

  /** The state after `c`. With `live` off it recomputes history and touches nothing else. */
  private next(c: State, live: boolean): State {
    const now = c.tick * TICK
    this.ticking = c.tick
    this.passes++
    let world = c.world, nextCmd = c.nextCmd
    let active: Active[] = [...c.active]
    const sent: { a: Active; loc?: Loc }[] = []
    const cancelled: Active[] = []
    const passing = this.passing
    const ctx: Ctx = {
      now, budget: { left: BUDGET },
      world: () => world,
      setWorld: w => {
        if (!w?.pisa || !w.bricks || !w.mortar || !w.wall) throw new Error('`update` has to return the whole world')
        world = w
      },
      send: (eff, duration, plan) => {
        const a = send(world, active, nextCmd++, eff as Cmd, now, (duration?.ms ?? 0) / 1000)
        active.push(a)
        sent.push({ a, loc: plan.loc })
        return a.id
      },
      poll: id => active.find(a => a.id === id)?.state ?? { status: 'failed', error: 'command was lost' },
      cancel: id => {
        const a = active.find(x => x.id === id)
        if (a?.state.status !== 'running') return
        active = active.filter(x => x.id !== id)
        cancelled.push(a)
      },
      enter: plan => {
        const l = plan.loc
        if (!live || !l || !this.breakpoints.length) return
        if (passing.some(p => p.file === l.file && p.line === l.line)) return
        if (this.breakpoints.some(b => b.file === l.file && b.line === l.line)) throw new Interrupt(l)
      },
    }
    // Commands that ended last tick have been seen by the plan after this step.
    const ended = active.filter(a => a.state.status !== 'running').map(a => a.id)
    const exec = c.exec && step(c.exec, ctx)
    if (live) this.passing = []
    active = active.filter(a => !ended.includes(a.id))
    if (cancelled.length) world = haltArms(world, active, cancelled)

    let status: RunStatus = 'running', message: string | undefined
    if (exec?.status === 'done') status = 'done'
    else if (exec?.status === 'failed') {
      status = 'failed'
      message = exec.error
      world = halt(world)
    }
    const r = tick(world, active, now)
    const t = c.tick + 1

    if (live) {
      for (const { a, loc } of sent) this.openLog({
        id: a.id, runId: c.runId, time: now, tick: c.tick, machine: a.cmd?.machine ?? 'plan', text: textOf(a.cmd), cmd: a.cmd, status: 'running', loc,
      })
      for (const { id } of cancelled) this.closeLog(id, 'cancelled', now)
      for (const a of r.active) if (a.state.status !== 'running') this.closeLog(a.id, a.state.status === 'ok' ? 'ok' : 'failed', now + TICK, a.state.error)
      this.markPlaced(r.world, r.rested, t)
      if (status !== 'running') {
        const failed = status === 'failed'
        this.marks.push({ tick: t, kind: failed ? 'fail' : 'done', label: message ?? 'Plan finished' })
        this.openLog({ id: -t, runId: c.runId, time: now, tick: c.tick, endedAt: now, machine: 'plan', text: failed ? 'plan failed' : 'plan finished', status: failed ? 'failed' : 'ok', error: message })
      }
    }
    return { tick: t, world: r.world, exec, active: status === 'running' ? r.active : [], nextCmd, status, message, runId: c.runId, keep: false }
  }

  private markPlaced(b: Site, rested: string[], t: number) {
    for (const k of rested) {
      const n = b.bricks[k]
      if (!n?.asleep) continue
      const slot = b.wall.slots.find(s => Math.abs(s.pose.x - n.pose.x) < 10 && Math.abs(s.pose.y - n.pose.y) < 10 && Math.abs(s.pose.z - n.pose.z) < 10 && isPlaced(b, s))
      if (slot) this.lastBrick = t
      if (slot) this.marks.push({ tick: t, kind: 'brick', label: slot.id })
    }
  }

  private openLog(e: LogEntry) {
    this.logFrom = Math.min(this.logFrom, this.log.length)
    this.log.push(e)
    this.logById.set(e.id, e)
    this.version++
  }
  private closeLog(id: number, status: LogEntry['status'], at = this.cur.tick * TICK, error?: string) {
    const e = this.logById.get(id)
    if (!e || e.status !== 'running') return
    Object.assign(e, { status, endedAt: at, error })
    this.logFrom = Math.min(this.logFrom, this.log.lastIndexOf(e))
    this.version++
  }

  private push(s: State) {
    this.states.push(s)
    this.cur = s
    this.version++
    // Thin out what has just become old.
    const i = this.states.length - RECENT
    if (i > 0 && this.states.length % 256 === 0) {
      const edge = s.tick - RECENT
      this.states = this.states.filter(o => o.keep || o.tick >= edge || o.tick % this.spacing === 0)
      if (this.states.length > RECENT + KEEP) this.spacing *= 2
    }
  }

  /** Swap the current state for one changed from outside the plan. */
  private replace(s: State) {
    const n = { ...s, keep: true }
    this.states[this.states.length - 1] = n
    this.cur = n
    this.version++
  }

  /** Forget the future, if we are looking at the past. */
  private branch() {
    if (!this.past) return
    const t = this.cur.tick, now = t * TICK
    this.states = this.states.filter(s => s.tick < t)
    this.states.push(this.cur)
    this.log = this.log.filter(l => l.tick < t)
    this.logFrom = 0
    this.lastBrick = Math.min(this.lastBrick, t)
    this.logById = new Map(this.log.map(l => [l.id, l]))
    const active = new Set(this.cur.active.filter(a => a.state.status === 'running').map(a => a.id))
    for (const l of this.log) if (l.endedAt !== undefined && (l.endedAt > now + 1e-9 || active.has(l.id))) Object.assign(l, { status: 'running', endedAt: undefined, error: undefined })
    this.marks = this.marks.filter(m => m.tick <= t)
    this.version++
  }

  private at(t: number): State {
    let lo = 0, hi = this.states.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.states[mid].tick <= t) lo = mid
      else hi = mid - 1
    }
    let s = this.states[lo]
    while (s.tick < t) s = this.next({ ...s, status: 'running' }, false)
    // Anything but the newest state was running, and is now on hold.
    return s.status === 'running' ? { ...s, status: 'paused' } : s
  }

  /** Tick being computed; the worker derives `Math.random` from it, to keep plans repeatable. */
  get clock() { return this.ticking }
  /** Counts computed ticks. The same tick can be computed again, and must then draw the same numbers. */
  passes = 0

  // --- Views ---

  frame(): Frame {
    const c = this.cur
    return {
      tick: c.tick, lastTick: this.lastTick, firstTick: this.states[0].tick,
      status: this.past && c.status === 'running' ? 'paused' : c.status,
      lastStatus: this.states.at(-1)!.status, message: c.message, runId: c.runId, speed: this.speed, simulating: !!this.sim, world: c.world, active: activeLocs(c.exec),
    }
  }
  logView = () => this.log
  /** What changed in the log since the last call: it is the same up to `from`, and `entries` from there. */
  logPatch() {
    const from = Math.min(this.logFrom, this.log.length)
    this.logFrom = this.log.length
    return { from, entries: this.log.slice(from) }
  }
  marksView = () => this.marks
  tree = (): PlanNodeView | null => this.cur.exec && this.view(this.cur.exec, 0)

  private view(x: Exec, depth: number): PlanNodeView {
    const n = x.plan.node
    const v: PlanNodeView = { ...describe(x.plan), id: x.id, status: x.status, loc: x.plan.loc, childCount: 0 }
    if (x.status !== 'pending') v.startedAt = x.startedAt
    if (x.endedAt !== undefined) v.endedAt = x.endedAt
    if (x.error) v.error = x.error
    // Children that have not started are known only for these.
    const rest: AnyPlan[] = n.tag === 'seq' || n.tag === 'par' || n.tag === 'race' ? n.inner.slice(x.kids.length) : []
    v.childCount = x.kids.length + rest.length
    if (v.childCount && depth < MAX_DEPTH && (x.status === 'running' || x.status === 'failed' || depth === 0 || this.expanded.has(x.id))) v.children = [
      ...x.kids.map(k => this.view(k, depth + 1)),
      ...rest.slice(0, 100).map((p, i) => this.view(start(p, `${x.id}.${x.kids.length + i}`, 0), depth + 1)),
    ]
    return v
  }
}

/** Joints whose move was cancelled must not coast. */
function haltArms(w: Site, active: readonly Active[], cancelled: readonly Active[]): Site {
  const pisa = structuredClone(w.pisa)
  const busy = new Set(active.filter(a => a.state.status === 'running').flatMap(a => uses(a.cmd)))
  const loose = new Set(cancelled.flatMap(a => uses(a.cmd)).filter(u => !busy.has(u)))
  for (const arm of ['pnp', 'lns'] as const)
    for (const [name, j] of Object.entries(pisa[arm].joints)) if (loose.has(`${arm} ${name}`)) Object.assign(j, { target: j.pos, vel: 0 })
  const parked = (m: 'wagon' | 'petra' | 'panama') => (active.some(a => a.cmd.type === 'drive' && a.cmd.machine === m) ? {} : { speed: 0, driving: null })
  Object.assign(pisa, parked('wagon'))
  return {
    ...w, pisa,
    petra: w.petra && { ...w.petra, ...parked('petra'), dispense: active.some(a => a.cmd.type === 'dispense') ? w.petra.dispense : null },
    panama: w.panama && { ...w.panama, ...parked('panama'), pouring: active.some(a => a.cmd.type === 'pour') && w.panama.pouring },
  }
}

/** Also for commands that are missing parts, which get refused but are still shown. */
const textOf = (c: Cmd) => {
  try { return cmdText(c) } catch { return String(c?.type ?? 'not a command') }
}

const source = (f: Function) => {
  // Undo what compiling does to imported names: `_site.isFinished.call(void 0, x)` was `isFinished(x)`.
  const s = f.toString().replace(/\s+/g, ' ').replace(/\b_\w+\.(\w+)(\.call\(void 0, ?)?/g, (_, name, call) => (call ? `${name}(` : name))
  return s.length > 90 ? `${s.slice(0, 88)}…` : s
}

function describe(p: AnyPlan): Pick<PlanNodeView, 'tag' | 'label' | 'machine'> {
  const n = p.node, tag = n.tag
  switch (n.tag) {
    case 'prim': return { tag, label: textOf(n.eff), machine: n.eff?.machine }
    case 'named': return { tag, label: n.name }
    case 'seq':
    case 'par':
    case 'race': return { tag, label: n.inner.length ? `${n.inner.length} steps` : 'nothing to do' }
    case 'wait':
    case 'while': return { tag, label: source(n.pred) }
    case 'sleep': return { tag, label: `${n.duration.ms} ms` }
    case 'ret': return { tag, label: String(n.ret) }
    case 'fail': return { tag, label: n.reason }
    default: return { tag, label: '' }
  }
}
