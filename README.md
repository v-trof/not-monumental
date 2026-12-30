# not monumental

I was curious how much opus could 1 shot and why their slides didn't show time travel debugging and language sever capabilities for plan

---

A plan editor and simulator for bricklaying robots, inspired by
[Monumental](https://www.monumental.co) and their post
[Controlling Robots with TypeScript](https://buildmonumental.substack.com/p/plans-as-data).
A fan project with no connection to them.

```
bun install
bun run dev      # http://127.0.0.1:5198
bun test tests   # headless: plans build whole walls, get interrupted, travel in time
```

Open `04-build-a-wall.ts`, press Ctrl+Enter. Then stop it, knock a few bricks
off, change `height`, and run it again.

`05-whole-fleet.ts` is a small house and takes hours of robot time. "Simulate
all", next to the timeline, runs on as fast as it can until the plan ends, a
number of simulated hours is over, or no brick has been placed for a while.
Afterwards the whole build is on the timeline.

## Walls

`wallSegment({ from, to, height })` is one straight wall with a target height.
The robots stay on its right. `defineSite({ walls: [...] })` takes one or more:
with `corners` their ends interlock, `openings` leaves out doors and windows,
and `gable` carries on above the target height. There are no lintels, so an
opening goes up to the top of its wall.

## Plans

Plans live in `workspace/` and are data: `cmd`, `seq`, `par`, `race`, `dyn`,
`while_`, `wait`, `bind`, `ret`, `update`, `zoom`, `recover`, `ensure`.
`dyn` gets a snapshot of the world and returns the plan to run next.

Plans do not remember progress. `workspace/lib/bricklaying.ts` asks the world
whether each goal already holds (is there a brick in this slot, mortar under
it, a fitting brick in the gripper, are we standing close enough) and does only
what is missing. That is why the default run mode keeps the world: running a
plan again *is* resuming it.

A file exports the plan as `default`, and optionally its starting `site`.

## How it fits together

| | |
|---|---|
| `src/core/plan.ts` | The DSL. Imported by plans as `@nm/plan`. |
| `src/core/site.ts`, `robot.ts` | World, commands, wall designs, kinematics. `@nm/site`. Millimetres, degrees, litres. |
| `src/core/clearance.ts`, `route.ts` | Whether Pisa touches itself; ways past the other crane and around the walls. |
| `src/engine/interp.ts` | Interpreter: an immutable execution tree and a `step` function. |
| `src/engine/sim.ts`, `physics.ts` | Mock robots and very simple physics, 30 ticks per second. |
| `src/engine/engine.ts` | History, seeking, stepping, breakpoints, branching. |
| `src/engine/worker.ts` | Runs all of that in a worker. |
| `src/scene/` | The robots and the 3D view (three.js). |
| `src/ui/` | Editor (Monaco), state viewer, command log, timeline. |
| `server/` | Files in `workspace/`, and a bridge to `typescript-language-server`. Listens on localhost only. |

Every tick is a pure function of the state before it. Going back is picking an
older state, and continuing from there drops what came after. States older than
a minute are thinned to one per second or fewer, and the rest recomputed when needed, so
plans should not read clocks or other outside state (`Math.random` is seeded).

## The robots

- **Pisa** lays bricks. Two cranes on one wagon, `pnp` (pick and place) and
  `lns` (lick and stick, the mortar hopper), each with `lift`, `swing`, `elbow`
  and `wrist`. It drives with its levelling legs up and works with them down.
  An interlock stops a crane before it touches the other one, a mast or the
  wagon. Its command waits, and fails if the way does not clear in 3 seconds.
- **Petra** carries eight bays of bricks and puts one on its tray on request.
- **Panama** carries mortar and pours it into Pisa's hopper.

Both go to the yard to be filled up (`Cmd.restock`).

Dimensions are estimates from photos.
