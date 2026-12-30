/**
 * The Plan DSL.
 *
 * A plan is *data*: a tree of tagged nodes describing work. Building one does
 * nothing; an interpreter walks it, one tick at a time. `W` is the world the
 * plan may look at, `E` the effects (robot commands) it may emit, and `R` the
 * value it returns.
 */

/** A duration. Build one with {@link ms} or {@link sec}. */
export type Duration = { readonly ms: number }
export const ms = (n: number): Duration => ({ ms: n })
export const sec = (n: number): Duration => ({ ms: n * 1000 })

/** Focus on part of a world: how to read it, and how to write it back. */
export type Lens<S, A> = { readonly get: (s: S) => A; readonly set: (s: S, a: A) => S }

/** Where in the plan source a node was built. Used for breakpoints and highlighting. */
export type Loc = { readonly file: string; readonly line: number }

export type PlanNode<W, E, R = void> =
  /** Run an effect in the (simulated) real world. */
  | { tag: 'prim'; eff: E; duration?: Duration }
  /** Give a plan a name, shown in the plan state viewer. */
  | { tag: 'named'; name: string; inner: Plan<W, E, R> }
  /** Run plans one by one. Returns the last result. */
  | { tag: 'seq'; inner: Plan<W, E, any>[] }
  /** Run plans at the same time and merge their results. */
  | { tag: 'par'; inner: Plan<W, E, any>[]; merge: (rs: any[]) => R }
  /** Run plans at the same time; the first to finish cancels the others. */
  | { tag: 'race'; inner: Plan<W, E, any>[] }
  /** Look at the world, then decide what to do. */
  | { tag: 'dyn'; fun: (w: W) => Plan<W, E, R> }
  /** Change the world model by hand, for bookkeeping. */
  | { tag: 'update'; fun: (w: W) => W }
  /** Run a plan against a part of the world. */
  | { tag: 'zoom'; inner: Plan<any, E, R>; lens: Lens<W, any> }
  /** Repeat a plan while the predicate holds. It is checked against a fresh world each time. */
  | { tag: 'while'; pred: (w: W) => boolean; inner: Plan<W, E, any> }
  /** Block until the predicate holds. */
  | { tag: 'wait'; pred: (w: W) => boolean; timeout?: Duration }
  /** Let time pass. */
  | { tag: 'sleep'; duration: Duration }
  /** Feed the result of one plan into the next. */
  | { tag: 'bind'; act: Plan<W, E, any>; next: (a: any) => Plan<W, E, R> }
  /** Return a value, to be picked up by `bind`. */
  | { tag: 'ret'; ret: R }
  /** Fail, with a reason. */
  | { tag: 'fail'; reason: string }
  /** If the plan fails, run the handler instead. */
  | { tag: 'recover'; inner: Plan<W, E, R>; handler: (reason: string) => Plan<W, E, R> }

const INTERNAL = /[\\/]core[\\/]plan\.|[\\/]core[\\/]site\./

/** Finds the workspace file and line that called a smart constructor. */
function here(): Loc | undefined {
  const stack = new Error().stack
  if (!stack) return
  for (const line of stack.split('\n')) {
    if (INTERNAL.test(line)) continue
    const m = /workspace:\/\/\/?([^\s():]+\.ts):(\d+)/.exec(line)
    if (m) return { file: m[1], line: Number(m[2]) }
  }
}

export class Plan<W, E, R = void> {
  readonly loc?: Loc
  constructor(readonly node: PlanNode<W, E, R>, loc = here()) {
    this.loc = loc
  }

  /** Name this plan, so it shows up as one step in the plan state viewer. */
  named(name: string): Plan<W, E, R> {
    return new Plan({ tag: 'named', name, inner: this })
  }
  /** Repeat while the predicate holds. */
  while(pred: (w: W) => boolean): Plan<W, E, void> {
    return new Plan<W, E, void>({ tag: 'while', pred, inner: this })
  }
  /** Run only if the predicate holds. */
  if(pred: (w: W) => boolean): Plan<W, E, R | void> {
    return dyn<W, E, R | void>(w => (pred(w) ? this : (noop as Plan<any, any, any>)))
  }
  /** Run another plan after this one. */
  then<R2>(next: Plan<W, E, R2>): Plan<W, E, R2> {
    return new Plan<W, E, R2>({ tag: 'seq', inner: [this, next] })
  }
  /** Use this plan's result to build the next plan. */
  bind<R2>(next: (r: R) => Plan<W, E, R2>): Plan<W, E, R2> {
    return new Plan<W, E, R2>({ tag: 'bind', act: this, next })
  }
  /** Lift a plan over one property of a bigger world: `plan.zoom('pisa')`. */
  zoom<P extends string>(prop: P): Plan<{ [K in P]: W }, E, R> {
    return this.focus<{ [K in P]: W }>({ get: x => x[prop], set: (x, a) => ({ ...x, [prop]: a }) })
  }
  /** Lift a plan over any lens. */
  focus<X>(lens: Lens<X, W>): Plan<X, E, R> {
    return new Plan<X, E, R>({ tag: 'zoom', inner: this, lens })
  }
  /** Handle failure. */
  recover(handler: (reason: string) => Plan<W, E, R>): Plan<W, E, R> {
    return new Plan({ tag: 'recover', inner: this, handler })
  }
  /** Try again when it fails, up to `times` extra attempts. */
  retry(times: number): Plan<W, E, R> {
    return times <= 0 ? this : this.recover(() => this.retry(times - 1))
  }

  // The same constructors as the free functions below, so `Plan.seq(...)` works too.
  /** Send a command. With a duration, the step takes at least that long. */
  static cmd = <E>(eff: E, duration?: Duration): Plan<any, E> => cmd(eff, duration)
  /** Run plans in order. */
  static seq = <W, E>(...inner: Plan<W, E, any>[]): Plan<W, E> => seq(...inner)
  /** Run plans at the same time; finishes when all of them have. */
  static parallel = <W, E>(...inner: Plan<W, E, any>[]): Plan<W, E> => par(...inner)
  /** Run plans at the same time; the first to finish cancels the rest. */
  static race = <W, E>(...inner: Plan<W, E, any>[]): Plan<W, E> => race(...inner)
  /** Decide what to do from a snapshot of the world, taken when this step starts. */
  static dyn = <W, E, R = void>(fun: (w: W) => Plan<W, E, R>): Plan<W, E, R> => dyn(fun)
  /** Keep running `body` while `pred` holds. */
  static while = <W, E>(pred: (w: W) => boolean, body: Plan<W, E, any>): Plan<W, E> => while_(pred, body)
  /** Wait until the world satisfies `pred`. Fails after `timeout`, if given. */
  static wait = <W>(pred: (w: W) => boolean, timeout?: Duration): Plan<W, never> => wait(pred, timeout)
  /** Let time pass. */
  static sleep = (duration: Duration): Plan<any, never> => sleep(duration)
  /** Return a value. */
  static ret = <R>(value: R): Plan<any, never, R> => ret(value)
  /** Stop with a reason. */
  static fail = (reason: string): Plan<any, never, never> => fail(reason)
}

/** Send a command. With a duration, the step takes at least that long. */
export const cmd = <E>(eff: E, duration?: Duration): Plan<any, E> => new Plan<any, E>({ tag: 'prim', eff, duration })

/** Run plans in order. */
export const seq = <W, E>(...inner: Plan<W, E, any>[]): Plan<W, E> => new Plan<W, E>({ tag: 'seq', inner })

/** Run plans at the same time; finishes when all of them have. */
export const par = <W, E>(...inner: Plan<W, E, any>[]): Plan<W, E> =>
  new Plan<W, E>({ tag: 'par', inner, merge: () => undefined })

/** Run plans at the same time and collect what they return. */
export const parAll = <W, E, R>(...inner: Plan<W, E, R>[]): Plan<W, E, R[]> =>
  new Plan<W, E, R[]>({ tag: 'par', inner, merge: rs => rs })

/** Run plans at the same time; the first to finish cancels the rest. */
export const race = <W, E>(...inner: Plan<W, E, any>[]): Plan<W, E> => new Plan<W, E>({ tag: 'race', inner })

/** Decide what to do from a snapshot of the world, taken when this step starts. */
export const dyn = <W, E, R = void>(fun: (w: W) => Plan<W, E, R>): Plan<W, E, R> => new Plan({ tag: 'dyn', fun })

/** Keep running `body` while `pred` holds. */
export const while_ = <W, E>(pred: (w: W) => boolean, body: Plan<W, E, any>): Plan<W, E> =>
  new Plan<W, E>({ tag: 'while', pred, inner: body })

/** Wait until the world satisfies `pred`. Fails after `timeout`, if given. */
export const wait = <W>(pred: (w: W) => boolean, timeout?: Duration): Plan<W, never> =>
  new Plan<W, never>({ tag: 'wait', pred, timeout })

/** Keep doing `body` until `pred` holds, then stop it. */
export const until = <W, E>(pred: (w: W) => boolean, body: Plan<W, E, any>): Plan<W, E> =>
  race<W, E>(wait(pred) as Plan<W, E>, body)

/**
 * Establish an invariant: do nothing if it already holds, otherwise run `body`
 * and check that it holds afterwards. This is what makes plans resumable.
 */
export const ensure = <W, E>(name: string, pred: (w: W) => boolean, body: Plan<W, E, any>): Plan<W, E> =>
  dyn<W, E>(w =>
    pred(w)
      ? (noop as Plan<W, E>)
      : seq<W, E>(body, dyn<W, E>(w2 => (pred(w2) ? noop : fail(`${name}: still does not hold`)) as Plan<W, E>)),
  ).named(name)

/** Let time pass. */
export const sleep = (duration: Duration): Plan<any, never> => new Plan<any, never>({ tag: 'sleep', duration })

/** Change the world model by hand. */
export const update = <W>(fun: (w: W) => W): Plan<W, never> => new Plan<W, never>({ tag: 'update', fun })

/** Return a value. */
export const ret = <R>(value: R): Plan<any, never, R> => new Plan<any, never, R>({ tag: 'ret', ret: value })

/** Stop with a reason. */
export const fail = (reason: string): Plan<any, never, never> => new Plan<any, never, never>({ tag: 'fail', reason })

/** The empty plan. */
export const noop: Plan<any, never> = new Plan<any, never>({ tag: 'seq', inner: [] }, undefined)
