import { describe, expect, test } from 'bun:test'
import { Engine } from '../src/engine/engine.ts'
import { BuildFailure } from '../src/engine/build.ts'
import { ik, fk, isFinished, isPlaced, type Site } from '../src/core/site.ts'
import { build, go } from './helpers.ts'

const placed = (w: Site) => w.wall.slots.filter(s => isPlaced(w, s)).length
const run = (entry: string, extra?: Record<string, string>) => {
  const e = new Engine()
  e.run(build(entry, extra), 'fresh')
  return e
}
const plan = (body: string) => ({ 't.ts': `import * as P from '@nm/plan'; import * as S from '@nm/site';\nconst {Plan,cmd,seq,par,dyn,race,wait,ret,sleep,ms,sec,fail,update,ensure,noop,while_,until} = P; const {Cmd,pnp,lns,wagon} = S;\nexport default ${body}` })
const lift = (e: Engine) => e.world.pisa.pnp.joints.lift.pos

/** A repeatable random source. */
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)

test('inverse kinematics lands where forward kinematics says', () => {
  const r = rng(7), base = { x: 120, y: -800, heading: 12 }
  let hits = 0
  for (let i = 0; i < 500; i++) {
    const arm = i % 2 ? 'pnp' : 'lns'
    const t = { x: r() * 2400 - 1200, y: r() * 2400 - 2000, z: r() * 1000, yaw: r() * 360 - 180 }
    const s = ik(base, arm, t, { lift: 500, swing: 0, elbow: 60, wrist: 0 })
    if (!s.ok) continue
    hits++
    const p = fk(base, arm, s.joints).tool
    expect(Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z)).toBeLessThan(0.01)
    expect(Math.abs(Math.sin(((p.yaw - t.yaw) * Math.PI) / 180))).toBeLessThan(1e-6)
  }
  expect(hits).toBeGreaterThan(200)
})

describe('the plan language', () => {
  test('bind passes values, update writes the world, zoom narrows it', () => {
    const e = run('t.ts', plan(`seq(
      ret(1100).bind(v => cmd(Cmd.actuate(pnp, 'lift', v))),
      update(n => ({ ...n, seen: true })).zoom('notes'))`))
    expect(go(e).status).toBe('done')
    expect(lift(e)).toBe(1100)
    expect(e.world.notes.seen).toBe(true)
  })
  test('race cancels the loser and the arm stops', () => {
    const e = run('t.ts', plan(`until(s => s.pisa.pnp.joints.lift.pos > 1000, cmd(Cmd.actuate(pnp, 'lift', 1700)))`))
    expect(go(e).status).toBe('done')
    expect(lift(e)).toBeLessThan(1100)
    expect(e.logView()[0].status).toBe('cancelled')
  })
  test('failure stops siblings; recover and retry handle it', () => {
    const bad = `par(cmd(Cmd.actuate(pnp, 'lift', 9999)), cmd(Cmd.actuate(lns, 'lift', 1500)))`
    const e = run('t.ts', plan(bad))
    expect(go(e).status).toBe('failed')
    expect(e.state.message).toContain('outside 0..1750')
    const f = run('t.ts', plan(`${bad}.retry(2).recover(r => cmd(Cmd.say(r)))`))
    expect(go(f).status).toBe('done')
    expect(f.logView().at(-2)!.text).toContain('outside')
  })
  test('two commands cannot share a joint', () => {
    const e = run('t.ts', plan(`par(cmd(Cmd.actuate(pnp, 'lift', 100)), cmd(Cmd.actuate(pnp, 'lift', 1500)))`))
    expect(go(e).message).toContain('busy')
  })
  test('loops without commands and endless recursion fail instead of hanging', () => {
    expect(go(run('t.ts', plan(`while_(() => true, noop)`))).message).toContain('without any time passing')
    expect(go(run('t.ts', plan(`(() => { const f = () => dyn(() => f()); return f() })()`))).status).toBe('failed')
    expect(go(run('t.ts', plan(`dyn(() => { throw new Error('boom') })`))).message).toContain('boom')
  })
  test('wait can time out and a slow step lasts its duration', () => {
    expect(go(run('t.ts', plan(`wait(() => false, sec(1))`))).message).toContain('Waited 1 s')
    const e = run('t.ts', plan(`cmd(Cmd.setpoint(pnp, 'lift', 950), sec(3))`))
    go(e)
    expect(e.state.tick / 30).toBeCloseTo(3, 0)
  })
  test('build errors point at a line', () => {
    try {
      build('x.ts', { 'x.ts': 'const a = 1\nconst = 2\n' })
      throw new Error('should not build')
    } catch (e) {
      expect(e).toBeInstanceOf(BuildFailure)
      expect((e as BuildFailure).loc?.line).toBe(2)
    }
  })
})

describe('building walls', () => {
  test('from depots', () => {
    const e = run('04-build-a-wall.ts')
    expect(go(e).message).toBeUndefined()
    expect(isFinished(e.world)).toBe(true)
  })
  test('with the whole fleet, in two colours, refilling the hopper', () => {
    const e = run('05-whole-fleet.ts')
    const s = go(e, 7200)
    expect(s.message).toBeUndefined()
    expect(isFinished(s.world)).toBe(true)
    expect(e.logView().filter(l => l.text.startsWith('pour')).length).toBeGreaterThan(1)
  })
  test('stopping at any moment and running again finishes the wall', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed), entry = seed % 2 ? '04-build-a-wall.ts' : '05-whole-fleet.ts'
      const e = run(entry)
      for (let i = 0; i < 12; i++) {
        go(e, r() * 40)
        e.stop()
        e.run(build(entry), 'keep-world')
      }
      const s = go(e, 7200)
      expect({ seed, status: s.status, message: s.message }).toEqual({ seed, status: 'done', message: undefined })
      expect(isFinished(s.world)).toBe(true)
    }
  }, 60_000)
  test('knocked bricks are put back', () => {
    const e = run('04-build-a-wall.ts')
    const r = rng(3)
    for (let i = 0; i < 6; i++) {
      go(e, 60)
      const mine = Object.values(e.world.bricks).filter(b => !b.heldBy && b.pose.y > -200)
      e.knock(mine[Math.floor(r() * mine.length)].id, { x: (r() - 0.5) * 600, y: r() > 0.5 ? 500 : -500, z: 100 })
    }
    const s = go(e, 7200)
    expect(s.message).toBeUndefined()
    expect(isFinished(s.world)).toBe(true)
  })
  test('a changed design is adopted without losing the wall', () => {
    const e = run('04-build-a-wall.ts')
    go(e, 100)
    const before = placed(e.world)
    expect(before).toBeGreaterThan(3)
    const taller = { '04-build-a-wall.ts': (require('node:fs').readFileSync('workspace/04-build-a-wall.ts', 'utf8') as string).replace('courses: 5', 'courses: 6') }
    e.run(build('04-build-a-wall.ts', taller), 'keep-world')
    expect(placed(e.world)).toBe(before)
    expect(e.world.wall.slots.length).toBeGreaterThan(27)
  })
})

describe('time travel', () => {
  test('an old tick is reproduced exactly, and history can be continued from it', () => {
    const e = run('04-build-a-wall.ts')
    const seen = new Map<number, string>()
    while (e.state.status === 'running') {
      e.advance()
      if (e.state.tick % 997 === 0) seen.set(e.state.tick, JSON.stringify(e.world))
    }
    const end = JSON.stringify(e.world.bricks)
    for (const [t, w] of [...seen].reverse()) {
      e.seek(t)
      expect(JSON.stringify(e.world)).toBe(w)
    }
    e.seek(3000)
    const n = e.logView().length
    e.resume()
    expect(e.lastTick).toBe(3000)
    expect(e.logView().length).toBeLessThan(n)
    go(e)
    expect(JSON.stringify(e.world.bricks)).toBe(end)
  })
  test('the world before a reset can still be visited', () => {
    const e = run('04-build-a-wall.ts')
    go(e, 100)
    const t = e.state.tick, n = placed(e.world)
    e.resetWorld(build('04-build-a-wall.ts').site!)
    expect(placed(e.world)).toBe(0)
    e.seek(t)
    expect(placed(e.world)).toBe(n)
  })
  test('stepping moves from command to command, both ways', () => {
    const e = run('01-first-command.ts')
    e.pause()
    e.stepCommand(1)
    expect(e.logView().map(l => l.text)).toEqual(['actuate "lift" 1400'])
    expect(lift(e)).toBe(1400)
    e.stepCommand(1)
    expect(lift(e)).toBe(600)
    e.stepCommand(-1)
    expect(lift(e)).toBe(1400)
    e.stepCommand(1)
    expect(lift(e)).toBe(600)
    e.resume()
    expect(go(e).status).toBe('done')
    expect(lift(e)).toBe(900)
    expect(e.logView().filter(l => l.machine === 'pnp').length).toBe(3)
  })
  test('breakpoints pause before the line runs, once', () => {
    const e = new Engine()
    e.setBreakpoints([{ file: '01-first-command.ts', line: 9 }])
    e.run(build('01-first-command.ts'), 'fresh')
    expect(go(e).status).toBe('paused')
    expect(lift(e)).toBe(1400)
    e.resume()
    expect(go(e).status).toBe('done')
  })
})

describe('physics', () => {
  test('mortar keeps its volume and is squashed to the joint', () => {
    const e = run('04-build-a-wall.ts')
    go(e)
    const beds = Object.values(e.world.mortar).filter(m => m.bedded)
    expect(beds.length).toBeGreaterThan(50)
    for (const m of beds) expect((m.size.l * m.size.w * m.size.h) / 1e6).toBeLessThan(m.volume * 1.35 + 0.001)
    const flat = beds.filter(m => Math.abs(m.size.h - 10) < 1)
    expect(flat.length).toBeGreaterThan(40)
  })
  test('a brick without support falls and comes to rest', () => {
    const e = run('04-build-a-wall.ts')
    go(e)
    const low = Object.values(e.world.bricks).filter(b => b.pose.y > -50 && b.pose.z < 20)
    for (const b of low) e.removeBrick(b.id)
    for (let i = 0; i < 300; i++) e.advance()
    expect(Object.values(e.world.bricks).every(b => b.asleep)).toBe(true)
    expect(Math.min(...Object.values(e.world.bricks).filter(b => b.pose.y > -50).map(b => b.pose.z))).toBeLessThan(15)
  })
})

describe('odd orders', () => {
  test('two breakpoints in one tick both stop once', () => {
    const e = new Engine()
    e.setBreakpoints([{ file: 't.ts', line: 4 }, { file: 't.ts', line: 5 }])
    e.run(build('t.ts', plan(`seq(\nret(1),\nret(2),\ncmd(Cmd.say('x')))`)), 'fresh')
    const stops = []
    for (let i = 0; i < 4 && go(e).status === 'paused'; i++) { stops.push(e.state.message); e.resume() }
    expect(stops).toEqual(['Breakpoint at t.ts:4', 'Breakpoint at t.ts:5'])
  })
  test('a paused robot holds still while a brick falls', () => {
    const e = run('t.ts', plan(`cmd(Cmd.actuate(pnp, 'lift', 1700, 50))`))
    go(e, 1)
    e.pause()
    const at = lift(e), tick = e.state.tick
    e.knock(Object.keys(e.world.bricks)[0], { x: 0, y: -300, z: 300 })
    while (e.live) e.advance()
    expect(e.state.tick).toBeGreaterThan(tick)
    expect(lift(e)).toBe(at)
    e.resume()
    expect(go(e).status).toBe('done')
  })
  test('a cancelled joint stops though its arm is busy', () => {
    const e = run('t.ts', plan(`par(until(s => s.pisa.pnp.joints.lift.pos > 1000, cmd(Cmd.actuate(pnp, 'lift', 1700))), cmd(Cmd.actuate(pnp, 'swing', 200, 40)))`))
    go(e)
    expect(lift(e)).toBeLessThan(1100)
  })
  test('the log follows a run that is replaced, and a branch from the tick of a cancel', () => {
    const e = run('t.ts', plan(`race(sleep(sec(1)), cmd(Cmd.actuate(pnp, 'lift', 1700, 50)))`))
    go(e)
    e.seek(Math.round(e.logView()[0].endedAt! * 30))
    e.edit(['notes', 'a'], 1)
    expect(e.logView()[0].status).toBe('running')
    e.run(build('t.ts', plan('noop')), 'keep-world')
    expect(e.logView()[0].status).toBe('cancelled')
  })
  test('broken plans fail instead of breaking the simulator', () => {
    for (const bad of [
      `seq(false as any, noop)`, `ret(1).bind(() => {})`, `fail('x').recover(() => {})`, `update(w => {})`, `cmd(undefined as any)`,
      `update(x => x).focus({ get: s => s, set: () => { throw new Error('lens') } })`,
      `seq(cmd(Cmd.legs(true)), cmd(Cmd.line(pnp, { x: 500, y: -200, z: 300 } as any)))`, `cmd(Cmd.actuate(pnp, 'lift', 1000, 0))`,
      `(() => { const f = () => seq(sleep(ms(30)), dyn(() => f())); return f() })()`,
    ]) {
      const e = run('t.ts', plan(bad))
      expect([bad, go(e).status]).toEqual([bad, 'failed'])
      structuredClone([e.tree(), e.frame()])
      expect(JSON.stringify(e.world.pisa)).not.toContain('null,"vel"')
    }
  })
  test('update cannot change the past', () => {
    const e = run('t.ts', plan(`seq(sleep(sec(1)), update(w => { w.notes.a = 1; return w }))`))
    go(e)
    expect(e.world.notes.a).toBe(1)
    e.seek(3)
    expect(e.world.notes.a).toBeUndefined()
  })
  test('knocking a held brick does nothing, not even to the future', () => {
    const e = run('04-build-a-wall.ts')
    go(e, 300, () => !!e.world.pisa.pnp.holding)
    const t = e.state.tick, id = e.world.pisa.pnp.holding!
    go(e, 10)
    const last = e.lastTick
    e.seek(t)
    e.knock(id, { x: 1, y: 0, z: 0 })
    expect(e.lastTick).toBe(last)
  })
  test('what lay on a brick that is moved by hand falls', () => {
    const e = new Engine()
    const all = Object.values(e.world.bricks), low = all[0]
    const top = all.find(b => b.pose.y === low.pose.y && b.pose.z === 50)!
    e.edit(['bricks', low.id, 'pose', 'x'], low.pose.x + 600)
    while (e.live) e.advance()
    expect(e.world.bricks[top.id].pose.z).toBe(0)
  })
})

describe('plans that have to cope', () => {
  const finishes = (e: Engine) => {
    const s = go(e, 4000)
    expect([s.status, s.message]).toEqual(['done', undefined])
    expect(isFinished(s.world)).toBe(true)
  }
  test('the brick being picked is knocked away', () => {
    const e = run('04-build-a-wall.ts')
    const grips = () => e.logView().filter(l => l.text === 'grip')
    go(e, 300, () => grips().length > 0)
    const id = (e.state.active.find(a => a.cmd.type === 'grip')!.s as { brick: string }).brick
    e.knock(id, { x: 900, y: 0, z: 0 })
    go(e, 0.5)
    expect(grips()[0].status).toBe('failed')
    expect(e.world.pisa.pnp.holding).toBeNull()
    finishes(e)
  })
  test('the brick on the tray is taken away', () => {
    const e = run('05-whole-fleet.ts')
    go(e, 300, () => !!e.world.petra!.tray)
    e.removeBrick(e.world.petra!.tray!)
    go(e, 120)
    expect(e.state.status).toBe('running')
    expect(placed(e.world)).toBeGreaterThan(3)
  })
  test('Pisa is turned by hand where it stands', () => {
    const e = run('04-build-a-wall.ts')
    go(e, 300, () => e.logView().some(l => l.text.startsWith('line')))
    e.stop()
    e.edit(['pisa', 'pose', 'heading'], 90)
    e.run(build('04-build-a-wall.ts'), 'keep-world')
    finishes(e)
  })
  test('another design is built from the wall that is there', () => {
    const src = require('node:fs').readFileSync('workspace/04-build-a-wall.ts', 'utf8') as string
    const e = run('04-build-a-wall.ts')
    go(e)
    e.run(build('04-build-a-wall.ts', { '04-build-a-wall.ts': src.replace('courses: 5', 'courses: 3, origin: { x: 110, y: 0 }') }), 'keep-world')
    finishes(e)
  })
  test('the fleet joins a site where Pisa has moved', () => {
    const e = run('04-build-a-wall.ts')
    go(e)
    e.run(build('05-whole-fleet.ts'), 'keep-world')
    finishes(e)
  })
  test('scattered bricks come to rest', () => {
    for (const seed of [1, 15, 22]) {
      const e = run('04-build-a-wall.ts'), r = rng(seed)
      go(e)
      for (let k = 0; k < 25; k++) {
        const b = Object.values(e.world.bricks)
        e.knock(b[Math.floor(r() * b.length)].id, { x: (r() - 0.5) * 1800, y: (r() - 0.5) * 1800, z: r() * 600 })
        for (let i = 0; i < 20; i++) e.advance()
      }
      for (let i = 0; i < 1500 && e.live; i++) e.advance()
      expect([seed, e.live]).toEqual([seed, false])
    }
  })
})
