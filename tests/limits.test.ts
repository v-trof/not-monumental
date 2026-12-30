import { describe, expect, test } from 'bun:test'
import { Engine } from '../src/engine/engine.ts'
import { jointsOf, selfTouch, type Site } from '../src/core/site.ts'
import { build, go, lowHouse } from './helpers.ts'

const touch = (w: Site) => selfTouch({ pnp: jointsOf(w, 'pnp'), lns: jointsOf(w, 'lns') })
const run = (entry: string, extra?: Record<string, string>) => {
  const e = new Engine()
  e.run(build(entry, extra), 'fresh')
  return e
}
const plan = (body: string) => ({ 't.ts': `import { Plan, cmd, par, seq, sleep, sec } from '@nm/plan'; import { Cmd, pnp, lns } from '@nm/site'\nexport default ${body}` })

describe('Pisa cannot pass through itself', () => {
  for (const [name, body, what] of [
    ['an arm into the other mast', `seq(cmd(Cmd.actuate(pnp, 'elbow', 0)), cmd(Cmd.actuate(pnp, 'swing', 180)))`, "lns's mast"],
    ['a tool into the wagon', `seq(cmd(Cmd.actuate(pnp, 'swing', 40)), cmd(Cmd.actuate(pnp, 'lift', 0)))`, 'the wagon|a leg'],
    ['the cranes into each other', `par(cmd(Cmd.actuate(pnp, 'swing', 130)), cmd(Cmd.actuate(lns, 'swing', 50)), cmd(Cmd.actuate(pnp, 'elbow', 0)), cmd(Cmd.actuate(lns, 'elbow', 0)))`, ''],
  ]) test(name, () => {
    const e = run('t.ts', plan(body))
    const s = go(e, 60, () => {
      expect(touch(e.world)).toBeNull()
      return false
    })
    expect(s.status).toBe('failed')
    expect(s.message).toMatch(new RegExp(`Stopped: .*(${what}).* would collide`))
  })
  test('an arm that is held up carries on once the way is clear', () => {
    // The mortar crane stands where the other one wants to go, and leaves after two seconds.
    const e = run('t.ts', plan(`seq(
      par(cmd(Cmd.actuate(lns, 'swing', 90)), cmd(Cmd.actuate(lns, 'elbow', -30))),
      par(cmd(Cmd.actuate(pnp, 'elbow', 30)), cmd(Cmd.actuate(pnp, 'swing', 110)), seq(sleep(sec(2)), cmd(Cmd.actuate(lns, 'swing', 200)))))`))
    const s = go(e, 60, () => {
      expect(touch(e.world)).toBeNull()
      return false
    })
    expect([s.status, s.message]).toEqual(['done', undefined])
    expect(e.world.pisa.pnp.joints.swing.pos).toBe(110)
  })
  test('nor be put into itself by hand', () => {
    const e = new Engine()
    e.edit(['pisa', 'pnp', 'joints', 'elbow', 'pos'], 0)
    e.edit(['pisa', 'pnp', 'joints', 'swing', 'pos'], 180)
    expect(e.world.pisa.pnp.joints.elbow.pos).toBe(0)
    expect(e.world.pisa.pnp.joints.swing.pos).not.toBe(180)
  })
  test('not while building either', () => {
    for (const e of [run('04-build-a-wall.ts'), run('05-whole-fleet.ts', lowHouse())]) {
      const s = go(e, 7200, () => {
        const t = touch(e.world)
        if (t) throw new Error(`${t.what} at ${e.state.tick}`)
        return false
      })
      expect(s.status).toBe('done')
    }
  }, 30_000)
})

describe('simulating all', () => {
  const till = (e: Engine) => {
    while (e.sim) e.advance()
    return e.state
  }
  test('ends with the plan', () => {
    const e = run('04-build-a-wall.ts')
    e.simulate({ hours: 8, idleHours: 0.5 })
    expect(till(e).status).toBe('done')
  })
  test('stops at the most hours, and can go on from there', () => {
    const e = run('04-build-a-wall.ts')
    e.simulate({ hours: 0.05, idleHours: 1 })
    expect([till(e).status, e.state.tick, e.state.message]).toEqual(['paused', 0.05 * 108_000, 'Simulated 0.05 h, the most allowed'])
    e.simulate({ hours: 8, idleHours: 1 })
    expect(till(e).status).toBe('done')
  })
  test('stops when no brick is placed for too long', () => {
    const e = run('t.ts', plan(`sleep(sec(1e6))`))
    e.simulate({ hours: 8, idleHours: 0.1 })
    expect([till(e).status, e.state.tick, e.state.message]).toEqual(['paused', 0.1 * 108_000, 'No brick placed for 0.1 h'])
  })
  test('goes on from the latest moment when looking at the past', () => {
    const e = run('04-build-a-wall.ts')
    go(e, 100)
    e.pause()
    e.seek(500)
    e.simulate({ hours: 8, idleHours: 1 })
    expect(e.state.tick).toBe(3000)
    expect(till(e).status).toBe('done')
  })
  test('the log can be sent in parts', () => {
    const e = run('04-build-a-wall.ts')
    let copy: unknown[] = []
    const sync = () => {
      const { from, entries } = e.logPatch()
      copy = [...copy.slice(0, from), ...structuredClone(entries)]
      expect(copy).toEqual(structuredClone(e.logView()))
    }
    for (let i = 0; i < 12; i++) { go(e, 7.3); sync() }
    e.seek(900)
    e.resume()
    sync()
    go(e, 20)
    e.stop()
    sync()
  })
})
