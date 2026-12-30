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
  private worker: Worker

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data
      if (m.type === 'frame') this.frame.set(m.frame)
      else if (m.type === 'trace') this.trace.set(m.trace)
      else if (m.type === 'marks') this.marks.set(m.marks)
      else if (m.type === 'build-error') this.buildError.set({ message: m.message, loc: m.loc })
    }
    this.worker.onerror = e => this.buildError.set({ message: `Simulation crashed: ${e.message}` })
  }

  send(m: ToWorker) {
    if (m.type === 'run' || m.type === 'preview') this.buildError.set(null)
    this.worker.postMessage(m)
  }
}
