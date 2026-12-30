// A small house: four wall segments that interlock at the corners.
//
// Pisa builds, Petra hands it bricks and Panama fills its hopper. They work
// their way around the house, and go to the yard when they run out. This is
// hours of work, so use "Simulate all" next to the timeline.
import { defineSite, wallSegment, type Bay, type SegmentOptions } from '@nm/site'
import { FOLLOW, buildWalls } from './lib/bricklaying'

/** Target height of the walls. The two ends go on above it as gables. */
const HEIGHT = 840
/** Between the centre lines of the walls. Multiples of 220, a brick and a joint. */
const LENGTH = 3080, DEPTH = 2200

const corners = [{ x: 0, y: 0 }, { x: LENGTH, y: 0 }, { x: LENGTH, y: DEPTH }, { x: 0, y: DEPTH }]

/** The wall from one corner to the next, with dark bricks in slanting lines. */
const wall = (id: string, corner: number, more: Partial<SegmentOptions> = {}) => wallSegment({
  id,
  from: corners[corner],
  to: corners[(corner + 1) % 4],
  height: HEIGHT,
  corners: 'both',
  color: ({ course, index, half }) => (!half && (index + Math.floor(course / 2)) % 4 === 0 ? 'dark' : 'red'),
  ...more,
})

const walls = [
  wall('back', 0, { openings: [{ at: 1160, width: 880, sill: 480 }] }),
  wall('right', 1, { gable: true }),
  // Two windows, and a door between them.
  wall('front', 2, { openings: [{ at: 500, width: 440, sill: 360 }, { at: 1270, width: 660 }, { at: 2150, width: 440, sill: 360 }] }),
  wall('left', 3, { gable: true }),
]

const bay = (color: Bay['color'], half = false): Bay => ({ color, half, count: 16 })
const start = { x: 500, y: -800, heading: 0 }

export const site = defineSite({
  walls,
  pisa: start,
  petra: {
    pose: { ...start, x: start.x + FOLLOW, heading: 180 },
    bays: [bay('red'), bay('red'), bay('red'), bay('red'), bay('red'), bay('dark'), bay('dark'), bay('red', true)],
  },
  panama: { pose: { ...start, x: start.x - FOLLOW } },
  yard: {
    bricks: { x: -4600, y: -2600, heading: 0 },
    mortar: { x: -4600, y: -400, heading: 0 },
  },
})

export default buildWalls
