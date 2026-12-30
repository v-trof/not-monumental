/**
 * Runs a plan against the simulator and remembers everything.
 *
 * A `State` is immutable and complete, so going back in time is picking an
 * older one, and continuing from there is just ticking again. Old states are
 * thinned out to one per second; the ones between are recomputed on demand,
 * which works because a tick is a pure function of the state before it.
 */
import type { Loc } from '../core/plan.ts'
import { cmdText, defineSite, isPlaced, stretcherBond, type Cmd, type Site } from '../core/site.ts'
import { activeLocs, cancel, Interrupt, start, step, type AnyPlan, type Ctx, type Exec } from './interp.ts'
import { Draft, released } from './physics.ts'
import type { Built } from './build.ts'
import type { Frame, LogEntry, PlanNodeView, RunMode, RunStatus, TimelineMark } from './protocol.ts'
import { halt, send, settling, TICK, tick, type Active } from './sim.ts'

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
const BUDGET = 20_000

export class Engine {
  private states: State[]
  private cur: State
  private log: LogEntry[] = []
  private logById = new Map<number, LogEntry>()
  private marks: TimelineMark[] = []
  private breakpoints: Loc[] = []
  /** Breakpoint we are standing on; it does not stop us again when we continue. */
  private passing: Loc | null = null
  private expanded = new Set<string>()
  private pristine = true
  private ticking = 0
  speed = 1
  playing = false
  /** Bumped when log, tree or marks may have changed. */
  version = 0

  constructor() {
    const world = defineSite({ wall: stretcherBond({ length: 1100, courses: 4 }), depots: [{ at: { x: 500, y: -1500 }, bricks: 24 }] })
    this.cur = { tick: 0, world, exec: null, active: [], nextCmd: 1, status: 'idle', runId: 0, keep: true }
    this.states = [this.cur]
  }

  // --- Loading plans ---

  preview(b: Built) {
    if (!this.pristine || !b.site) return
    this.replace({ ...this.cur, world: b.site })
  }

  run(b: Built, mode: RunMode, paused = false) {
    this.branch()
    let world = this.cur.world
    const own = b.site
    if (own && (mode === 'fresh' || this.pristine)) {
      this.swapWorld(own)
      world = this.cur.world
    }
    // Reality stays; the goal and any machine that was not there yet are new.
    else if (own) world = { ...world, wall: own.wall, petra: world.petra ?? own.petra, panama: world.panama ?? own.panama }
    world = halt(world)
    this.pristine = false
    const runId = this.cur.runId + 1
    this.passing = null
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
    this.passing = null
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
    this.meddle(d => {
      if (!d.w.bricks[id] || d.w.bricks[id].heldBy) return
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
    this.branch()
    const set = (o: any, i: number): any => {
      if (i === path.length) return value
      const c = Array.isArray(o) ? [...o] : { ...o }
      c[path[i]] = set(o?.[path[i]], i + 1)
      return c
    }
    let world: Site = set(this.cur.world, 0)
    // A joint moved by hand stays there.
    const [a, arm, js, j, leaf] = path as string[]
    if (a === 'pisa' && js === 'joints' && leaf === 'pos') {
      const crane = (world.pisa as any)[arm]
      world = { ...world, pisa: { ...world.pisa, [arm]: { ...crane, joints: { ...crane.joints, [j]: { pos: value, target: value, vel: 0 } } } } }
    }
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
      const r = tick(c.world, [], c.tick * TICK)
      this.push({ ...c, tick: c.tick + 1, world: r.world, keep: true })
      return
    }
    try {
      this.push(this.next(c, true))
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e
      this.passing = e.loc
      this.playing = false
      this.replace({ ...c, status: 'paused', message: `Breakpoint at ${e.loc.file}:${e.loc.line}` })
    }
    const n = this.cur
    if (n.status !== 'running') this.playing = false
  }

  /** The state after `c`. With `live` off it recomputes history and touches nothing else. */
  private next(c: State, live: boolean): State {
    const now = c.tick * TICK
    this.ticking = c.tick
    let world = c.world, nextCmd = c.nextCmd
    let active: Active[] = [...c.active]
    const sent: { a: Active; loc?: Loc }[] = []
    const cancelled: number[] = []
    const passing = this.passing
    const ctx: Ctx = {
      now, budget: { left: BUDGET },
      world: () => world,
      setWorld: w => void (world = w),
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
        cancelled.push(id)
      },
      enter: plan => {
        const l = plan.loc
        if (!live || !l || !this.breakpoints.length) return
        if (passing && passing.file === l.file && passing.line === l.line) return
        if (this.breakpoints.some(b => b.file === l.file && b.line === l.line)) throw new Interrupt(l)
      },
    }
    // Commands that ended last tick have been seen by the plan after this step.
    const ended = active.filter(a => a.state.status !== 'running').map(a => a.id)
    const exec = c.exec && step(c.exec, ctx)
    if (live) this.passing = null
    active = active.filter(a => !ended.includes(a.id))
    if (cancelled.length) world = haltArms(world, active)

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
        id: a.id, runId: c.runId, time: now, tick: c.tick, machine: a.cmd.machine, text: cmdText(a.cmd), cmd: a.cmd, status: 'running', loc,
      })
      for (const id of cancelled) this.closeLog(id, 'cancelled', now)
      for (const a of r.active) if (a.state.status !== 'running') this.closeLog(a.id, a.state.status === 'ok' ? 'ok' : 'failed', now + TICK, a.state.error)
      if (r.world.bricks !== c.world.bricks) this.markPlaced(c.world, r.world, t)
      if (status !== 'running') {
        const failed = status === 'failed'
        this.marks.push({ tick: t, kind: failed ? 'fail' : 'done', label: message ?? 'Plan finished' })
        this.openLog({ id: -t, runId: c.runId, time: now, tick: c.tick, endedAt: now, machine: 'plan', text: failed ? 'plan failed' : 'plan finished', status: failed ? 'failed' : 'ok', error: message })
      }
    }
    return { tick: t, world: r.world, exec, active: status === 'running' ? r.active : [], nextCmd, status, message, runId: c.runId, keep: false }
  }

  private markPlaced(a: Site, b: Site, t: number) {
    // Only a brick that just came to rest can fill a slot.
    for (const k in b.bricks) {
      const n = b.bricks[k], o = a.bricks[k]
      if (n === o || !n.asleep || !o || o.asleep) continue
      const slot = b.wall.slots.find(s => Math.abs(s.pose.x - n.pose.x) < 10 && Math.abs(s.pose.z - n.pose.z) < 10 && isPlaced(b, s))
      if (slot) this.marks.push({ tick: t, kind: 'brick', label: slot.id })
    }
  }

  private openLog(e: LogEntry) {
    this.log.push(e)
    this.logById.set(e.id, e)
    this.version++
  }
  private closeLog(id: number, status: LogEntry['status'], at = this.cur.tick * TICK, error?: string) {
    const e = this.logById.get(id)
    if (!e || e.status !== 'running') return
    Object.assign(e, { status, endedAt: at, error })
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
      this.states = this.states.filter(o => o.keep || o.tick >= edge || o.tick % KEYFRAME === 0)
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
    this.logById = new Map(this.log.map(l => [l.id, l]))
    for (const l of this.log) if (l.endedAt !== undefined && l.endedAt > now + 1e-9) Object.assign(l, { status: 'running', endedAt: undefined, error: undefined })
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

  // --- Views ---

  frame(): Frame {
    const c = this.cur
    return {
      tick: c.tick, lastTick: this.lastTick, firstTick: this.states[0].tick,
      status: this.past && c.status === 'running' ? 'paused' : c.status,
      message: c.message, runId: c.runId, speed: this.speed, world: c.world, active: activeLocs(c.exec),
    }
  }
  logView = () => this.log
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
    if (v.childCount && (x.status === 'running' || x.status === 'failed' || depth === 0 || this.expanded.has(x.id))) v.children = [
      ...x.kids.map(k => this.view(k, depth + 1)),
      ...rest.slice(0, 100).map((p, i) => this.view(start(p, `${x.id}.${x.kids.length + i}`, 0), depth + 1)),
    ]
    return v
  }
}

/** Arms whose straight-line move was cancelled must not coast. */
function haltArms(w: Site, active: readonly Active[]): Site {
  const pisa = structuredClone(w.pisa)
  for (const arm of ['pnp', 'lns'] as const) {
    if (active.some(a => a.cmd.machine === arm && a.state.status === 'running')) continue
    for (const j of Object.values(pisa[arm].joints)) Object.assign(j, { target: j.pos, vel: 0 })
  }
  pisa.speed = 0
  return {
    ...w, pisa,
    petra: w.petra && { ...w.petra, speed: 0, dispense: active.some(a => a.cmd.type === 'dispense') ? w.petra.dispense : null },
    panama: w.panama && { ...w.panama, speed: 0, pouring: active.some(a => a.cmd.type === 'pour') && w.panama.pouring },
  }
}

const source = (f: Function) => {
  // Undo what compiling does to imported names: `_site.isFinished.call(void 0, x)` was `isFinished(x)`.
  const s = f.toString().replace(/\s+/g, ' ').replace(/\b_\w+\.(\w+)(\.call\(void 0, ?)?/g, (_, name, call) => (call ? `${name}(` : name))
  return s.length > 90 ? `${s.slice(0, 88)}…` : s
}

function describe(p: AnyPlan): Pick<PlanNodeView, 'tag' | 'label' | 'machine'> {
  const n = p.node, tag = n.tag
  switch (n.tag) {
    case 'prim': return { tag, label: cmdText(n.eff), machine: n.eff.machine }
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
