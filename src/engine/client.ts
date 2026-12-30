import type { FromWorker, Frame, TimelineMark, ToWorker, Trace } from './protocol.ts'

export type BuildError = { message: string; loc?: { file: string; line: number } } | null

/**
 * The UI's handle on the simulation worker. Each `*Store` works with
 * `useSyncExternalStore(store.subscribe, store.get)`.
 */
export class Store<T> {
  private subs = new Set<() => void>()
  constructor(private value: T) {}
  get = () => this.value
  set(v: T) {
    this.value = v
    for (const s of this.subs) s()
  }
  subscribe = (f: () => void) => {
    this.subs.add(f)
    return () => void this.subs.delete(f)
  }
}

export class EngineClient {
  /** null until the first plan or preview is loaded. */
  readonly frame = new Store<Frame | null>(null)
  readonly trace = new Store<Trace>({ tree: null, log: [] })
  readonly marks = new Store<TimelineMark[]>([])
  readonly buildError = new Store<BuildError>(null)
  private worker!: Worker
  /** Pings without an answer. Several in a row mean a plan is stuck in a loop. */
  private unanswered = 0
  /** Settings to hand to a restarted worker. */
  private settings = new Map<string, ToWorker>()

  constructor() {
    this.spawn()
    setInterval(() => {
      if (++this.unanswered > 4) this.restart()
      else this.worker.postMessage({ type: 'ping' } satisfies ToWorker)
    }, 1500)
  }

  private spawn() {
    this.unanswered = 0
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data
      if (m.type === 'pong') this.unanswered = 0
      else if (m.type === 'frame') this.frame.set(m.frame)
      else if (m.type === 'trace') this.trace.set({ tree: m.tree, log: [...this.trace.get().log.slice(0, m.from), ...m.entries] })
      else if (m.type === 'marks') this.marks.set(m.marks)
      else if (m.type === 'build-error') this.buildError.set({ message: m.message, loc: m.loc })
    }
    this.worker.onerror = e => this.buildError.set({ message: `The simulator crashed: ${e.message}` })
  }

  private restart() {
    const world = this.frame.get()?.world
    this.worker.terminate()
    this.spawn()
    for (const m of this.settings.values()) this.worker.postMessage(m)
    if (world) this.worker.postMessage({ type: 'adopt-world', world } satisfies ToWorker)
    this.trace.set({ tree: null, log: [] })
    this.marks.set([])
    this.buildError.set({ message: 'The plan got stuck in an endless loop, so the simulator was restarted. The world is kept; its history is gone.' })
  }

  send(m: ToWorker) {
    if (m.type === 'run' || m.type === 'preview') this.buildError.set(null)
    if (m.type === 'speed' || m.type === 'breakpoints') this.settings.set(m.type, m)
    this.worker.postMessage(m)
  }
}
