// `dyn` looks at the world and then decides. Run this a few times with "Keep world":
// each run finds the lift where the last one left it, and does something else.
import { Plan, sec } from '@nm/plan'
import { Cmd, pnp, type Site } from '@nm/site'

const lift = (mm: number) => Plan.cmd(Cmd.setpoint(pnp, 'lift', mm), sec(2))

export default Plan.dyn((site: Site) => {
  const current = site.pisa.pnp.joints.lift.pos
  return current < 1000 ? lift(1300) : lift(600)
})
