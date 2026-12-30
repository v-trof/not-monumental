import { Engine } from '../src/engine/engine.ts'
import { build, go } from './helpers.ts'
import { isPlaced } from '../src/core/site.ts'
const e = new Engine(), t0 = performance.now()
e.run(build(process.argv[2]), 'fresh')
const s = go(e, Number(process.argv[3] ?? 3600))
console.log(s.status, s.message, 'sim', (s.tick / 30).toFixed(1), 's; wall', (performance.now() - t0).toFixed(0), 'ms')
console.log('placed', s.world.wall.slots.filter(x => isPlaced(s.world, x)).length, '/', s.world.wall.slots.length, 'lumps', Object.keys(s.world.mortar).length, 'hopper', s.world.pisa.lns.mortar.toFixed(2), 'states', (e as any).states.length)
for (const l of e.logView().slice(-Number(process.argv[4] ?? 12))) console.log(l.time.toFixed(2), l.machine, l.text, l.status, l.error ?? '', l.loc ? `${l.loc.file}:${l.loc.line}` : '')
