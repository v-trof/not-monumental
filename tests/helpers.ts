import { readdirSync, readFileSync } from 'node:fs'
import { buildPlan } from '../src/engine/build.ts'
import { Engine } from '../src/engine/engine.ts'

export const workspace = (extra: Record<string, string> = {}) => {
  const files: Record<string, string> = {}
  for (const f of readdirSync('workspace', { recursive: true }) as string[])
    if (f.endsWith('.ts')) files[f.replaceAll('\\', '/')] = readFileSync(`workspace/${f}`, 'utf8')
  return { ...files, ...extra }
}
export const build = (entry: string, extra?: Record<string, string>) => buildPlan(workspace(extra), entry)

/** Run until the plan ends, or for `max` simulated seconds. */
export function go(e: Engine, max = 3600, until: () => boolean = () => false) {
  const end = e.state.tick + max * 30
  while (e.state.status === 'running' && e.state.tick < end && !until()) e.advance()
  return e.state
}

/** The house of the fleet plan, low and without gables, so that it is done sooner. */
export const lowHouse = (height = 120) => ({
  '05-whole-fleet.ts': readFileSync('workspace/05-whole-fleet.ts', 'utf8').replace('HEIGHT = 840', `HEIGHT = ${height}`).replaceAll('gable: true', 'gable: false').replaceAll(/sill: \d+/g, 'sill: 60'),
})

/** A repeatable random source. */
export const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
