// Build one wall segment from stacks of loose bricks.
//
// A segment runs between two points and has a target height. Nothing here
// remembers progress: the plan looks for the first slot without a brick and
// fills it. So stop it, knock bricks off, raise the height and run again: it
// carries on from what is really there.
import { dyn, while_ } from '@nm/plan'
import { defineSite, isFinished, nextSlot, wallSegment, type Site } from '@nm/site'
import { placeBrick } from './lib/bricklaying'

const wall = wallSegment({
  from: { x: 0, y: 0 },
  to: { x: 1100, y: 0 },
  height: 300,
})

export const site = defineSite({
  walls: [wall],
  pisa: { x: 700, y: -800, heading: 0 },
  depots: [
    { at: { x: 900, y: -1330 }, bricks: 40 },
    { at: { x: 1180, y: -1330 }, bricks: 12, half: true },
  ],
})

export default while_(
  (site: Site) => !isFinished(site),
  dyn((site: Site) => placeBrick(nextSlot(site)!)),
)
