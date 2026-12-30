// Both cranes at once. `parallel` finishes when all of its steps have.
import { Plan } from '@nm/plan'
import { Cmd, lns, pnp, type ArmId, type JointId } from '@nm/site'

const move = (arm: ArmId, joint: JointId, to: number) => Plan.cmd(Cmd.actuate(arm, joint, to))

export default Plan.seq(
  move(pnp, 'lift', 900),
  Plan.parallel(
    move(pnp, 'swing', 30),
    move(lns, 'lift', 1400),
    move(lns, 'swing', -200),
  ),
  move(pnp, 'lift', 1200),
)
