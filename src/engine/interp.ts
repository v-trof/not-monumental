/**
 * The plan interpreter. The execution state is an immutable tree of `Exec`
 * nodes and `step` maps one tree to the next, so any past state can be kept,
 * looked at, and continued from.
 */
import type { Duration, Loc, Plan } from '../core/plan.ts'
import type { NodeStatus } from './protocol.ts'

export type AnyPlan = Plan<any, any, any>

export type Exec = {
  readonly id: string
  readonly plan: AnyPlan
  readonly status: NodeStatus
  readonly startedAt: number
  readonly endedAt?: number
  readonly error?: string
  readonly ret?: unknown
  /** Children created so far. For `while`, one per iteration, oldest dropped. */
  readonly kids: readonly Exec[]
  /** `while`: iterations started. */
  readonly count: number
  /** `prim`: id of the command that was sent. */
  readonly cmd?: number
}

export type CmdState = { status: 'running' | 'ok' | 'failed'; error?: string }

export interface Ctx {
  /** Simulated seconds. */
  now: number
  world(): any
  setWorld(w: any): void
  send(eff: unknown, duration: Duration | undefined, plan: AnyPlan): number
  poll(cmd: number): CmdState
  cancel(cmd: number): void
  /** Called when a node starts, before it does anything. May throw to abandon the tick. */
  enter(plan: AnyPlan, id: string): void
  /** Steps left this tick. Guards against loops in which no time passes. */
  budget: { left: number }
}

const KEEP_ITERATIONS = 200
/** Longest node id, which is its path. Deeper trees would overflow the stack. */
const MAX_PATH = 3000
/** Stands in for something that is not a plan, such as the `false` in `seq(ready && move)`. */
const NOT_A_PLAN = { node: { tag: 'fail', reason: 'Expected a plan here, but got something else. Use `noop` to do nothing.' } } as unknown as AnyPlan

export const start = (plan: AnyPlan, id: string, now: number): Exec => ({
  id, plan: plan?.node ? plan : NOT_A_PLAN, status: 'pending', startedAt: now, kids: [], count: 0,
})

/** Thrown through `step` to abandon a tick (breakpoints). Never caught as a plan failure. */
export class Interrupt extends Error {
  constructor(readonly loc: Loc) {
    super('interrupt')
  }
}

const settled = (x: Exec) => x.status !== 'running' && x.status !== 'pending'

export function cancel(x: Exec, ctx: Pick<Ctx, 'now' | 'cancel'>): Exec {
  if (settled(x)) return x
  if (x.cmd !== undefined) ctx.cancel(x.cmd)
  return { ...x, status: 'cancelled', endedAt: ctx.now, kids: x.kids.map(k => cancel(k, ctx)) }
}

/**
 * What is worth remembering of the plan of a node that is done. Its functions
 * hold on to the worlds they were given, which would keep every one in memory.
 */
function remains(x: Exec): AnyPlan {
  const { node, loc } = x.plan, kids = x.kids.map(k => k.plan)
  const text = (f: Function) => {
    const s = f.toString()
    return { toString: () => s }
  }
  switch (node.tag) {
    case 'dyn':
    case 'update':
    case 'bind':
    case 'recover':
    case 'zoom': return { node: { tag: node.tag }, loc } as unknown as AnyPlan
    case 'named': return { node: { ...node, inner: kids[0] }, loc } as unknown as AnyPlan
    case 'seq':
    case 'par':
    case 'race': return { node: { tag: node.tag, inner: kids }, loc } as unknown as AnyPlan
    case 'while':
    case 'wait': return { node: { tag: node.tag, pred: text(node.pred) }, loc } as unknown as AnyPlan
    default: return x.plan
  }
}

/** Advance a node as far as it goes without time passing. */
export function step(x: Exec, ctx: Ctx): Exec {
  const next = advance(x, ctx)
  return next.status === 'done' && next !== x ? { ...next, plan: remains(next) } : next
}

function advance(x0: Exec, ctx: Ctx): Exec {
  if (settled(x0)) return x0
  const node = x0.plan.node
  let x = x0
  if (x.status === 'pending') {
    if (--ctx.budget.left < 0)
      return { ...x, status: 'failed', endedAt: ctx.now, error: 'The plan keeps going without any time passing. Is there a loop with no command in it?' }
    if (x.id.length > MAX_PATH)
      return { ...x, status: 'failed', endedAt: ctx.now, error: 'Plans are nested too deep. To repeat something, use `while_` instead of a plan that starts itself.' }
    ctx.enter(x.plan, x.id)
    x = { ...x, status: 'running', startedAt: ctx.now }
  }

  const done = (kids: readonly Exec[], ret?: unknown): Exec => ({ ...x, kids, ret, status: 'done', endedAt: ctx.now })
  const failed = (error: string, kids: readonly Exec[] = x.kids): Exec => ({
    ...x, error, status: 'failed', endedAt: ctx.now, kids: kids.map(k => cancel(k, ctx)),
  })
  const running = (kids: readonly Exec[]): Exec => (x === x0 && sameKids(kids, x0.kids) ? x0 : { ...x, kids })
  /** Run user code; an exception becomes a plan failure. */
  const attempt = <T>(f: () => T): { ok: true; value: T } | { ok: false; error: string } => {
    try {
      return { ok: true, value: f() }
    } catch (e) {
      if (e instanceof Interrupt) throw e
      return { ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }
    }
  }
  /** A node with one child that is known, or made on first use. */
  const single = (make: () => AnyPlan, c: Ctx = ctx): Exec => {
    let k = x.kids[0]
    if (!k) {
      const r = attempt(make)
      if (!r.ok) return failed(r.error)
      if (!r.value?.node) return failed('Expected a plan here, but the function returned nothing. Return `noop` to do nothing.')
      k = start(r.value, `${x.id}.0`, ctx.now)
    }
    k = step(k, c)
    if (k.status === 'done') return done([k], k.ret)
    if (k.status === 'failed') return failed(k.error!, [k])
    return running([k])
  }

  switch (node.tag) {
    case 'prim': {
      if (x.cmd === undefined) {
        const r = attempt(() => ctx.send(node.eff, node.duration, x.plan))
        return r.ok ? { ...x, cmd: r.value } : failed(r.error)
      }
      const s = ctx.poll(x.cmd)
      if (s.status === 'ok') return done([])
      if (s.status === 'failed') return failed(s.error ?? 'command failed')
      return x
    }
    case 'named': return single(() => node.inner)
    case 'dyn': return single(() => node.fun(ctx.world()))
    case 'zoom': return single(() => node.inner, {
      ...ctx,
      budget: ctx.budget,
      world: () => node.lens.get(ctx.world()),
      setWorld: w => ctx.setWorld(node.lens.set(ctx.world(), w)),
    })
    case 'seq': {
      const kids = [...x.kids]
      for (let i = Math.max(0, kids.length - 1); i < node.inner.length; i++) {
        kids[i] = step(kids[i] ?? start(node.inner[i], `${x.id}.${i}`, ctx.now), ctx)
        if (kids[i].status === 'failed') return failed(kids[i].error!, kids)
        if (kids[i].status !== 'done') return running(kids)
      }
      return done(kids, kids.at(-1)?.ret)
    }
    case 'par':
    case 'race': {
      const kids: Exec[] = []
      for (let i = 0; i < node.inner.length; i++) {
        kids[i] = step(x.kids[i] ?? start(node.inner[i], `${x.id}.${i}`, ctx.now), ctx)
        const k = kids[i]
        const stop = k.status === 'failed' || (node.tag === 'race' && k.status === 'done')
        if (!stop) continue
        for (let j = i + 1; j < node.inner.length; j++) if (x.kids[j]) kids[j] = x.kids[j]
        if (k.status === 'failed') return failed(k.error!, kids)
        return done(kids.map(o => cancel(o, ctx)), k.ret)
      }
      if (!kids.every(k => k.status === 'done')) return running(kids)
      if (node.tag === 'race') return done(kids)
      const r = attempt(() => node.merge(kids.map(k => k.ret)))
      return r.ok ? done(kids, r.value) : failed(r.error, kids)
    }
    case 'while': {
      let kids = [...x.kids]
      let count = x.count
      for (;;) {
        const k = kids.at(-1)
        if (k && !settled(k)) {
          const s = step(k, ctx)
          kids[kids.length - 1] = s
          if (s.status === 'failed') return failed(s.error!, kids)
          if (s.status !== 'done') return count === x.count ? running(kids) : { ...x, kids, count }
        }
        const r = attempt(() => node.pred(ctx.world()))
        if (!r.ok) return failed(r.error, kids)
        if (!r.value) return { ...done(kids), count }
        if (--ctx.budget.left < 0) return failed('This loop repeats without any time passing. Does its body do nothing?', kids)
        kids = kids.slice(-KEEP_ITERATIONS)
        kids.push(start(node.inner, `${x.id}.${count++}`, ctx.now))
      }
    }
    case 'wait': {
      const r = attempt(() => node.pred(ctx.world()))
      if (!r.ok) return failed(r.error)
      if (r.value) return done([])
      if (node.timeout && ctx.now - x.startedAt >= node.timeout.ms / 1000)
        return failed(`Waited ${node.timeout.ms / 1000} s for a condition that never became true`)
      return x
    }
    case 'sleep': return ctx.now - x.startedAt >= node.duration.ms / 1000 - 1e-9 ? done([]) : x
    case 'update': {
      // It gets its own copy, so that changing it in place cannot change the past.
      const r = attempt(() => ctx.setWorld(node.fun(structuredClone(ctx.world()))))
      return r.ok ? done([]) : failed(r.error)
    }
    case 'bind': {
      let a = x.kids[0] ?? start(node.act, `${x.id}.0`, ctx.now)
      if (a.status !== 'done') a = step(a, ctx)
      if (a.status === 'failed') return failed(a.error!, [a])
      if (a.status !== 'done') return running([a])
      let b = x.kids[1]
      if (!b) {
        const r = attempt(() => node.next(a.ret))
        if (!r.ok) return failed(r.error, [a])
        b = start(r.value, `${x.id}.1`, ctx.now)
      }
      b = step(b, ctx)
      if (b.status === 'done') return done([a, b], b.ret)
      if (b.status === 'failed') return failed(b.error!, [a, b])
      return running([a, b])
    }
    case 'ret': return done([], node.ret)
    case 'fail': return failed(node.reason)
    case 'recover': {
      let a = x.kids[0] ?? start(node.inner, `${x.id}.0`, ctx.now)
      if (!settled(a)) a = step(a, ctx)
      if (a.status === 'done') return done([a], a.ret)
      if (a.status !== 'failed') return running([a])
      let b = x.kids[1]
      if (!b) {
        const r = attempt(() => node.handler(a.error!))
        if (!r.ok) return failed(r.error, [a])
        b = start(r.value, `${x.id}.1`, ctx.now)
      }
      b = step(b, ctx)
      if (b.status === 'done') return done([a, b], b.ret)
      if (b.status === 'failed') return failed(b.error!, [a, b])
      return running([a, b])
    }
  }
}

const sameKids = (a: readonly Exec[], b: readonly Exec[]) => a.length === b.length && a.every((k, i) => k === b[i])

/** Source lines of the running leaves. */
export function activeLocs(x: Exec | null, out: Loc[] = []): Loc[] {
  if (!x || x.status !== 'running') return out
  const live = x.kids.filter(k => k.status === 'running')
  if (!live.length && x.plan.loc) out.push(x.plan.loc)
  for (const k of live) activeLocs(k, out)
  return out
}
