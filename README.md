# not monumental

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
off, change `courses`, and run it again.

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
| `src/engine/interp.ts` | Interpreter: an immutable execution tree and a `step` function. |
| `src/engine/sim.ts`, `physics.ts` | Mock robots and very simple physics, 30 ticks per second. |
| `src/engine/engine.ts` | History, seeking, stepping, breakpoints, branching. |
| `src/engine/worker.ts` | Runs all of that in a worker. |
| `src/scene/` | The robots and the 3D view (three.js). |
| `src/ui/` | Editor (Monaco), state viewer, command log, timeline. |
| `server/` | Files in `workspace/`, and a bridge to `typescript-language-server`. Listens on localhost only. |

Every tick is a pure function of the state before it. Going back is picking an
older state, and continuing from there drops what came after. States older than
a minute are thinned to one per second and the rest recomputed when needed, so
plans should not read clocks or other outside state (`Math.random` is seeded).

## The robots

- **Pisa** lays bricks. Two cranes on one wagon, `pnp` (pick and place) and
  `lns` (lick and stick, the mortar hopper), each with `lift`, `swing`, `elbow`
  and `wrist`. It drives with its levelling legs up and works with them down.
- **Petra** carries eight bays of bricks and puts one on its tray on request.
- **Panama** carries mortar and pours it into Pisa's hopper.

Dimensions are estimates from photos.
