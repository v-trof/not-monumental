// Lay a small wall from stacks of loose bricks.
//
// Nothing here remembers progress. The plan looks for the first slot without a
// brick and fills it, so you can stop it, knock bricks off, change the wall
// below and run again: it carries on from what is really there.
import { dyn, while_ } from '@nm/plan'
import { defineSite, isFinished, nextSlot, stretcherBond, type Site } from '@nm/site'
import { placeBrick } from './lib/bricklaying'

const wall = stretcherBond({ length: 1100, courses: 5 })

export const site = defineSite({
  wall,
  pisa: { x: 700, y: -800, heading: 0 },
  depots: [
    { at: { x: 900, y: -1330 }, bricks: 24 },
    { at: { x: 1180, y: -1330 }, bricks: 6, half: true, perLayer: 3 },
  ],
})

export default while_(
  (site: Site) => !isFinished(site),
  dyn((site: Site) => placeBrick(nextSlot(site)!)),
)
