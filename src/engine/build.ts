/** Turns workspace TypeScript into a plan. */
import { transform } from 'sucrase'
import * as planLib from '../core/plan.ts'
import * as siteLib from '../core/site.ts'
import type { Site } from '../core/site.ts'
import type { Loc } from '../core/plan.ts'
import type { AnyPlan } from './interp.ts'

export class BuildFailure extends Error {
  constructor(message: string, readonly loc?: Loc) {
    super(message)
  }
}

const LIBS: Record<string, unknown> = { '@nm/plan': planLib, '@nm/site': siteLib }

const norm = (path: string) => {
  const out: string[] = []
  for (const p of path.split('/')) {
    if (p === '..') out.pop()
    else if (p && p !== '.') out.push(p)
  }
  return out.join('/')
}

export type Built = { plan: AnyPlan; site?: Site }

export function buildPlan(files: Record<string, string>, entry: string): Built {
  // Default is 10 frames; helpers nested in helpers need more to find their source line.
  Error.stackTraceLimit = 25
  const cache = new Map<string, { exports: any }>()

  const load = (path: string, from?: string): any => {
    const hit = cache.get(path)
    if (hit) return hit.exports
    const source = files[path]
    if (source === undefined) throw new BuildFailure(`There is no file ${path}`, from ? { file: from, line: 1 } : undefined)
    let code: string
    try {
      // Sucrase keeps every token on its own line, so stack traces need no source maps.
      code = transform(source, { transforms: ['typescript', 'imports'], filePath: path, production: true, disableESTransforms: true }).code
    } catch (e: any) {
      throw new BuildFailure(String(e.message).replace(/^Error transforming [^:]*: /, ''), e.loc ? { file: path, line: e.loc.line } : undefined)
    }
    const mod = { exports: {} as any }
    cache.set(path, mod)
    const require = (spec: string) => {
      if (spec in LIBS) return LIBS[spec]
      if (!spec.startsWith('.')) throw new BuildFailure(`Cannot import "${spec}". Plans can import @nm/plan, @nm/site and files in the workspace.`, { file: path, line: 1 })
      const base = norm(`${path.split('/').slice(0, -1).join('/')}/${spec}`)
      const target = [base, `${base}.ts`, `${base}/index.ts`].find(p => p in files)
      return load(target ?? base, path)
    }
    const fn = (0, eval)(`(function(require,module,exports){${code}\n})\n//# sourceURL=workspace:///${path}`)
    fn(require, mod, mod.exports)
    return mod.exports
  }

  try {
    const m = load(entry)
    const plan = m.default ?? m.plan
    if (!plan?.node) throw new BuildFailure(`${entry} does not export a plan. End it with \`export default <plan>\`.`)
    if (m.site !== undefined && !m.site?.pisa) throw new BuildFailure(`The \`site\` exported by ${entry} is not a site. Make one with \`defineSite\`.`)
    return { plan, site: m.site }
  } catch (e) {
    if (e instanceof BuildFailure) throw e
    const err = e instanceof Error ? e : new Error(String(e))
    const m = /workspace:\/\/\/?([^\s():]+\.ts):(\d+)/.exec(err.stack ?? '')
    throw new BuildFailure(`${err.name}: ${err.message}`, m ? { file: m[1], line: Number(m[2]) } : undefined)
  }
}
