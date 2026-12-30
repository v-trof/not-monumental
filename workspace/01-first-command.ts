// A plan is data. Building one does nothing; press Run (Ctrl+Enter) to send it to the robot.
import { Plan, sec } from '@nm/plan'
import { Cmd, pnp } from '@nm/site'

const lift = (mm: number) => Plan.cmd(Cmd.actuate(pnp, 'lift', mm), sec(1))

export default Plan.seq(
  lift(1400),
  lift(600),
  lift(900),
)
