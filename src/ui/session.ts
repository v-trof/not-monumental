/** The one engine client, and what the UI remembers between visits. */
import { EngineClient } from '../engine/client.ts'
import type { Frame, Limits, Loc, RunMode } from '../engine/protocol.ts'
import { Store, persisted, throttled } from './store.ts'
import { FIRST_PLAN, workspace } from './workspace.ts'

export const client = new EngineClient()

export const TICKS_PER_SECOND = 30
export const mode = persisted<RunMode>('nm.mode', 'keep-world')
/** The plan to run whatever file is open; null follows the editor. */
export const pinned = persisted<string | null>('nm.pinned', null)
/** The plan that Run starts. */
export const entry = new Store<string | null>(null)
/** The world, at a rate people can read. */
export const slowFrame = throttled(client.frame, 8)
/** The brick picked in the 3D view, for the world tree to show. */
export const picked = new Store<{ brick: string } | null>(null)

/** Whether the plan tree and the editor should keep the running step in view. */
export const follow = persisted('nm.follow', true)
/** Whether they do right now. Looking around by hand stops it until the next run. */
export const following = new Store(follow.get())
/** The user is looking around by hand. */
export const lookAround = () => { if (following.get() && isLive(client.frame.get())) following.set(false) }

/** Whether the user asked for the build that is on show, rather than typing having caused it. */
export const askedToRun = new Store(false)

export const isLive = (f: Frame | null) => f?.status === 'running' || f?.status === 'paused'
export const isPast = (f: Frame | null) => !!f && f.tick < f.lastTick

/** When Simulate all gives up. */
export const limits = persisted<Limits>('nm.limits', { hours: 8, idleHours: 0.5 })

/** Finish the plan at hand as fast as possible, or run it from the start if there is nothing to finish. */
export function simulateAll() {
  const last = client.frame.get()?.lastStatus
  if (last === 'running' || last === 'paused') client.send({ type: 'simulate', limits: limits.get() })
  else run(limits.get())
}

export function run(simulate?: Limits) {
  const e = entry.get()
  if (!e) return
  workspace.markRun()
  hasRun = true
  askedToRun.set(true)
  void workspace.saveAll()
  client.send({ type: 'breakpoints', list: workspace.breakpoints.get() })
  const files = workspace.sources()
  ranWith = JSON.stringify(files)
  client.send({ type: 'run', files, entry: e, mode: mode.get(), simulate })
}
export const pauseOrResume = () => client.send({ type: client.frame.get()?.status === 'running' ? 'pause' : 'resume' })
export const step = (dir: 1 | -1) => client.send({ type: 'step', dir })

let hasRun = false
/** The source of the last run, to tell when its build error is out of date. */
let ranWith = ''
let previewed = ''
let timer: ReturnType<typeof setTimeout>
/** Show the plan's site before its first run. */
function preview() {
  if (hasRun) {
    if (client.buildError.get() && JSON.stringify(workspace.sources()) !== ranWith) client.buildError.set(null)
    return
  }
  clearTimeout(timer)
  timer = setTimeout(() => {
    const e = entry.get()
    if (!e || hasRun) return
    const files = workspace.sources(), id = JSON.stringify([e, files])
    if (id === previewed) return
    previewed = id
    client.send({ type: 'preview', files, entry: e })
  }, 100)
}

let lastPlan: string | null = null
function chooseEntry() {
  const files = workspace.view.get().files.map(f => f.path)
  const plan = (p: string | null) => (p && files.includes(p) ? p : null)
  // Files in lib/ are parts of plans, so opening one keeps the plan it was opened from.
  const open = plan(workspace.path(workspace.active.get()))
  if (open && !open.startsWith('lib/')) lastPlan = open
  const e = plan(pinned.get()) ?? plan(lastPlan) ?? plan(FIRST_PLAN) ?? files.find(f => !f.startsWith('lib/')) ?? null
  if (e !== entry.get()) entry.set(e)
}

export function startSession() {
  for (const s of [workspace.view, workspace.active, pinned]) s.subscribe(chooseEntry)
  entry.subscribe(preview)
  workspace.onChange = preview
  let sent: Loc[] | null = null
  workspace.breakpoints.subscribe(() => {
    const list = workspace.runBreakpoints()
    if (JSON.stringify(list) !== JSON.stringify(sent)) client.send({ type: 'breakpoints', list: (sent = list) })
  })
  let runId = 0
  client.frame.subscribe(() => {
    const id = client.frame.get()?.runId ?? 0
    if (id === runId) return
    runId = id
    following.set(follow.get())
  })
  // Show the line a breakpoint stopped at.
  let shown: string | undefined
  client.frame.subscribe(() => {
    const f = client.frame.get(), message = f?.status === 'paused' ? f.message : undefined
    if (message === shown) return
    shown = message
    const at = /^breakpoint.* (\S+\.ts):(\d+)$/i.exec(message ?? '')
    if (at) workspace.openLoc({ file: at[1], line: Number(at[2]) })
  })
  void workspace.start()
}
