// Pisa builds, Petra hands it bricks in the right colour, Panama keeps the hopper full.
import { defineSite, stretcherBond, type Bay } from '@nm/site'
import { FOLLOW, buildWall } from './lib/bricklaying'

const wall = stretcherBond({
  length: 2420,
  courses: 8,
  // A dark zigzag.
  color: (course, index) => ((index + Math.floor(course / 2)) % 4 === course % 4 ? 'dark' : 'red'),
})

const bays: Bay[] = [
  { color: 'red', count: 16 }, { color: 'red', count: 16 }, { color: 'red', count: 16 }, { color: 'red', count: 16 },
  { color: 'dark', count: 16 }, { color: 'dark', count: 16 },
  { color: 'red', count: 16, half: true }, { color: 'dark', count: 16, half: true },
]

const start = { x: 500, y: -800, heading: 0 }

export const site = defineSite({
  wall,
  pisa: start,
  hopper: 2,
  petra: { pose: { ...start, x: start.x + FOLLOW, heading: 180 }, bays },
  panama: { pose: { ...start, x: start.x - FOLLOW } },
})

export default buildWall
