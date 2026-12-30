/** Hosts the engine off the main thread, so a slow or stuck plan cannot freeze the UI. */
import { BuildFailure, buildPlan, type Built } from './build.ts'
import { Engine } from './engine.ts'
import type { FromWorker, ToWorker } from './protocol.ts'
import { TICK } from './sim.ts'

const engine = new Engine()
const post = (m: FromWorker) => self.postMessage(m)
let built: Built | null = null
let sentVersion = -1, sentMarks = -1, dirty = true, traceAt = 0, shownAt = 0
/** The user did something, so show the result right away. */
let asked = false
/** While simulating everything, the page is updated this rarely (ms): drawing takes time from simulating. */
const SIM_UPDATE = 1000

// Plans must be repeatable, so chance comes from the simulated clock.
let draws = 0, drawPass = -1
Math.random = () => {
  if (drawPass !== engine.passes) {
    drawPass = engine.passes
    draws = 0
  }
  const x = Math.sin((engine.clock + 1) * 12.9898 + ++draws * 78.233) * 43758.5453
  return x - Math.floor(x)
}

function handle(m: ToWorker) {
  switch (m.type) {
    case 'run':
    case 'preview': {
      try {
        built = buildPlan(m.files, m.entry)
      } catch (e) {
        const f = e instanceof BuildFailure ? e : new BuildFailure(String(e))
        return post({ type: 'build-error', message: f.message, loc: f.loc })
      }
      if (m.type === 'preview') engine.preview(built)
      else {
        engine.run(built, m.mode, m.paused)
        if (m.simulate) engine.simulate(m.simulate)
      }
      return
    }
    case 'pause': return engine.pause()
    case 'resume': return engine.resume()
    case 'stop': return engine.stop()
    case 'simulate': return engine.simulate(m.limits)
    case 'seek': return engine.seek(m.tick)
    case 'step': return engine.stepCommand(m.dir)
    case 'speed': return void (engine.speed = Math.max(0.05, Math.min(64, m.value)))
    case 'breakpoints': return engine.setBreakpoints(m.list)
    case 'expand': return engine.expand(m.ids)
    case 'reset-world': return engine.resetWorld(built?.site ?? new Engine().world)
    case 'knock': return engine.knock(m.brick, m.impulse)
    case 'remove-brick': return engine.removeBrick(m.brick)
    case 'adopt-world': return engine.meddle(d => void Object.assign(d.w, m.world))
    case 'ping': return post({ type: 'pong' })
    case 'edit-world': return engine.edit(m.path, m.value)
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  handle(e.data)
  if (e.data.type !== 'ping') dirty = asked = true
}

let last = performance.now(), owed = 0
function loop() {
  const t = performance.now()
  owed += Math.min(0.1, (t - last) / 1000) * engine.speed
  last = t
  if (engine.sim) {
    // Work in turns, so that messages still get through. Look at the clock only now and then.
    while (engine.sim && performance.now() - t < 100) for (let i = 0; i < 100 && engine.sim; i++) engine.advance()
    owed = 0
    dirty = true
  } else if (engine.live) {
    while (owed >= TICK && engine.live) {
      engine.advance()
      owed -= TICK
      dirty = true
      // Too fast for this machine: run as fast as it can instead of falling behind.
      if (performance.now() - t > 14) owed = 0
    }
  } else owed = 0
  const simulating = !!engine.sim, now = performance.now()
  const due = !simulating || asked || now - shownAt >= SIM_UPDATE
  if (dirty && due) {
    dirty = false
    if (simulating) shownAt = now
    post({ type: 'frame', frame: engine.frame() })
  }
  if (engine.version !== sentVersion && due && (simulating || t - traceAt > (engine.playing ? 120 : 0))) {
    sentVersion = engine.version
    traceAt = t
    post({ type: 'trace', tree: engine.tree(), ...engine.logPatch() })
    const marks = engine.marksView()
    const key = marks.length * 1e6 + (marks.at(-1)?.tick ?? 0)
    if (key !== sentMarks) {
      sentMarks = key
      post({ type: 'marks', marks })
    }
  }
  asked = false
  setTimeout(loop, simulating ? 0 : 12)
}
post({ type: 'ready' })
loop()
