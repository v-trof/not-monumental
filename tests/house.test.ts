import { describe, expect, test } from 'bun:test'
import { Engine } from '../src/engine/engine.ts'
import { COURSE, isFinished, isPlaced, wallSegment, joinSegments, type Site, type Slot } from '../src/core/site.ts'
import { overlap, rect } from '../src/core/geometry.ts'
import { build, go, lowHouse, rng } from './helpers.ts'

const PLAN = '05-whole-fleet.ts'
const placed = (w: Site) => w.wall.slots.filter(s => isPlaced(w, s)).length
const start = (height?: number) => {
  const e = new Engine()
  e.run(build(PLAN, lowHouse(height)), 'fresh')
  return e
}
const finishes = (e: Engine) => {
  e.simulate({ hours: 6, idleHours: 0.3 })
  const s = go(e, 6 * 3600)
  expect([s.status, s.message]).toEqual(['done', undefined])
  expect(isFinished(s.world)).toBe(true)
}

describe('wall segments', () => {
  const house = build(PLAN).site!.wall
  test('no two slots of the house overlap', () => {
    const { slots } = house
    for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++)
      if (slots[i].course === slots[j].course && overlap(rect(slots[i]), rect(slots[j]))) throw new Error(`${slots[i].id} overlaps ${slots[j].id}`)
  })
  test('every brick rests on two sides of its middle when its turn comes', () => {
    const below = new Map<number, Slot[]>()
    for (const s of house.slots) {
      if (s.course) {
        const a = (s.pose.yaw * Math.PI) / 180
        const carried = (side: number) => {
          const p = { pose: { x: s.pose.x + (Math.cos(a) * side * s.size.l) / 4, y: s.pose.y + (Math.sin(a) * side * s.size.l) / 4, yaw: s.pose.yaw }, size: { l: s.size.l / 3, w: 40 } }
          return below.get(s.course - 1)!.some(o => overlap(rect(o), rect(p)))
        }
        expect([s.id, carried(-1), carried(1)]).toEqual([s.id, true, true])
      }
      below.set(s.course, [...(below.get(s.course) ?? []), s])
    }
  })
  test('the target height decides the courses, and a gable goes on above it', () => {
    const at = { from: { x: 0, y: 0 }, to: { x: 1100, y: 0 } }
    expect(wallSegment({ ...at, height: 610 }).height).toBe(600)
    const g = wallSegment({ ...at, height: 600, gable: true })
    expect(g.courses).toBe(10)
    expect(Math.max(...g.slots.map(s => s.course))).toBe(13)
    expect(g.slots.at(-1)!.pose.z).toBe(10 + 13 * COURSE)
  })
  test('mistakes are explained', () => {
    const at = { from: { x: 0, y: 0 }, to: { x: 1000, y: 0 }, height: 300 }
    expect(() => wallSegment({ ...at, corners: 'both' })).toThrow('multiple of 220')
    expect(() => joinSegments([wallSegment(at), wallSegment(at)])).toThrow('its own `id`')
  })
})

describe('building a house', () => {
  test('the fleet builds it, going to the yard for more', () => {
    const e = start(180)
    finishes(e)
    expect(e.logView().filter(l => l.text === 'restock').length).toBeGreaterThan(0)
    expect(e.logView().filter(l => l.text.startsWith('pour')).length).toBeGreaterThan(1)
    expect(e.logView().filter(l => l.status === 'failed').map(l => l.error)).toEqual([])
  }, 60_000)
  for (const seed of [1, 2, 3]) test(`stopping at any moment and running again finishes it (${seed})`, () => {
    const r = rng(seed), e = start()
    for (let i = 0; i < 15; i++) {
      go(e, r() * 160)
      e.stop()
      e.run(build(PLAN, lowHouse()), 'keep-world')
    }
    finishes(e)
  }, 60_000)
  test('the brick on the tray is taken away', () => {
    const e = start()
    go(e, 300, () => !!e.world.petra!.tray)
    e.removeBrick(e.world.petra!.tray!)
    go(e, 120)
    expect(e.state.status).toBe('running')
    expect(placed(e.world)).toBeGreaterThan(3)
  })
  test('the fleet joins a site where a wall stands and Pisa has moved', () => {
    const e = new Engine()
    e.run(build('04-build-a-wall.ts'), 'fresh')
    go(e)
    e.run(build(PLAN, lowHouse()), 'keep-world')
    finishes(e)
  }, 60_000)
})
