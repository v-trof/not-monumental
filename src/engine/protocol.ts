/** Messages between the UI and the simulation worker. */
import type { Cmd, MachineId, Site, Brick } from '../core/site.ts'
import type { Loc } from '../core/plan.ts'

export type RunStatus =
  | 'idle'      // no plan loaded
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'stopped'   // stopped by the user; world is kept

export type NodeStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'

/** Serialisable view of the plan's execution tree. */
export type PlanNodeView = {
  /** Path from the root, such as `0.2.1`. Stable for a run. */
  id: string
  tag: string
  /** The name of a named plan, the command text of a prim, or a summary. */
  label: string
  status: NodeStatus
  machine?: MachineId
  loc?: Loc
  /** Simulated seconds. */
  startedAt?: number
  endedAt?: number
  error?: string
  /** Present when expanded. */
  children?: PlanNodeView[]
  /** Number of children, also when they are left out. */
  childCount: number
}

export type LogEntry = {
  id: number
  runId: number
  /** Simulated seconds. */
  time: number
  /** History tick at which it was sent; seek here to see the world at that moment. */
  tick: number
  endedAt?: number
  machine: MachineId | 'plan'
  text: string
  /** The effect as data, for commands. */
  cmd?: Cmd
  status: 'running' | 'ok' | 'failed' | 'cancelled'
  error?: string
  loc?: Loc
}

/** What the UI shows. Sent at most once per animation frame. */
export type Frame = {
  /** Tick this frame shows, and the last tick recorded. When they differ we are looking at the past. */
  tick: number
  lastTick: number
  /** Oldest tick still kept. */
  firstTick: number
  status: RunStatus
  /** Status at the latest tick, also when looking at the past. */
  lastStatus: RunStatus
  /** Why it failed, or why it paused (`breakpoint plan.ts:12`). */
  message?: string
  runId: number
  speed: number
  /** Running as fast as possible, until the plan ends or a limit is reached. */
  simulating: boolean
  world: Site
  /** Source lines being executed right now. */
  active: Loc[]
}

/** When to give up on simulating a whole plan. In simulated hours. */
export type Limits = {
  /** In all. */
  hours: number
  /** Without a brick being placed. */
  idleHours: number
}

/** Sent less often than frames, and only when changed. */
export type Trace = { tree: PlanNodeView | null; log: LogEntry[] }

/** Marks on the timeline: runs, failures, bricks placed. */
export type TimelineMark = { tick: number; kind: 'run' | 'brick' | 'fail' | 'done'; label: string }

export type RunMode =
  /** Keep bricks, mortar and robots where they are; adopt the plan's wall design. The default. */
  | 'keep-world'
  /** Start from the plan's exported `site`. */
  | 'fresh'

export type ToWorker =
  /** `files` maps workspace-relative paths to TypeScript source. */
  | { type: 'run'; files: Record<string, string>; entry: string; mode: RunMode; paused?: boolean; simulate?: Limits }
  /** Build the plan and its site without running, to preview them. Never touches a world that has history. */
  | { type: 'preview'; files: Record<string, string>; entry: string }
  | { type: 'pause' }
  /** Continue. When looking at the past, this drops the future and branches from here. */
  | { type: 'resume' }
  | { type: 'stop' }
  /** Carry on from the latest moment as fast as possible. */
  | { type: 'simulate'; limits: Limits }
  /** Move through time. */
  | { type: 'seek'; tick: number }
  /** Run until the next command starts, or go back to the previous one. */
  | { type: 'step'; dir: 1 | -1 }
  | { type: 'speed'; value: number }
  | { type: 'breakpoints'; list: Loc[] }
  /** Plan nodes whose children the UI wants, beyond the running path. */
  | { type: 'expand'; ids: string[] }
  | { type: 'reset-world' }
  /** Meddle with the world, to test that plans recover. */
  | { type: 'knock'; brick: string; impulse: { x: number; y: number; z: number } }
  | { type: 'remove-brick'; brick: string }
  | { type: 'edit-world'; path: (string | number)[]; value: unknown }
  /** Replace the world, after the worker had to be restarted. */
  | { type: 'adopt-world'; world: Site }
  | { type: 'ping' }

export type FromWorker =
  | { type: 'ready' }
  | { type: 'pong' }
  | { type: 'frame'; frame: Frame }
  /** The log is unchanged before `from`. */
  | { type: 'trace'; tree: PlanNodeView | null; from: number; entries: LogEntry[] }
  | { type: 'marks'; marks: TimelineMark[] }
  /** The plan could not be built. */
  | { type: 'build-error'; message: string; loc?: Loc }

export type { Site, Brick, Cmd, Loc, MachineId }
