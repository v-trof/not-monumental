/**
 * Serves the workspace's plan files, bridges the TypeScript language server to
 * the browser, and (after `bun run build`) serves the app itself.
 *
 * It can write files, so it only listens on this machine and only answers our
 * own pages: see `trusted`.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { readdir, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import type { ServerWebSocket, Subprocess } from 'bun'

export const PORT = 5199
export const DEV_PORT = 5198
const ROOT = realpathSync(resolve(import.meta.dir, '..'))
const WORKSPACE = realpathSync(join(ROOT, 'workspace'))
const DIST = join(ROOT, 'dist')
/** Where the editor may look, but not write: the DSL's own source and TypeScript's lib files. */
const READ_ONLY = [join(ROOT, 'src', 'core'), join(ROOT, 'node_modules', 'typescript', 'lib')]

// --- Guard ----------------------------------------------------------------

const HOSTS = new Set([PORT, DEV_PORT].flatMap(p => [`localhost:${p}`, `127.0.0.1:${p}`]))

/** Host stops DNS rebinding; Origin stops other sites from posting to us. */
function trusted(req: Request, kind: 'page' | 'read' | 'write') {
  if (!HOSTS.has(req.headers.get('host') ?? '')) return false
  const origin = req.headers.get('origin')
  if (kind === 'page') return true // following a link here is fine
  if (origin === null) return kind === 'read' && !['cross-site', 'same-site'].includes(req.headers.get('sec-fetch-site') ?? '')
  return origin.startsWith('http://') && HOSTS.has(origin.slice('http://'.length))
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** Windows paths differ in case, if only in the drive letter. */
const fold = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path)
const inside = (dir: string, path: string) => fold(path).startsWith(fold(dir + sep))
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

/** The real path of the nearest part of `path` that exists, so links cannot lead out of the workspace. */
function realAncestor(path: string): string {
  // A link to nowhere counts as existing, so that resolving it fails instead of writing through it.
  const exists = (p: string) => existsSync(p) || !!lstatSync(p, { throwIfNoEntry: false })
  for (let p = path; ; p = dirname(p)) if (exists(p) || dirname(p) === p) return realpathSync(p)
}

/** Turns a workspace-relative path from the browser into a path on disk, or throws. */
export function workspacePath(rel: unknown): string {
  if (typeof rel !== 'string' || !rel || rel.length > 200) throw new HttpError(400, 'Missing file name')
  const parts = rel.split('/')
  const ok = parts.every(p => SEGMENT.test(p) && !/[. ]$/.test(p) && !DEVICE.test(p) && p.toLowerCase() !== 'node_modules')
  if (!ok) throw new HttpError(400, `"${rel}" is not a valid file name`)
  if (!rel.endsWith('.ts')) throw new HttpError(400, 'File names must end in .ts')
  const path = join(WORKSPACE, ...parts)
  const real = realAncestor(path)
  if (real !== WORKSPACE && !inside(WORKSPACE, real)) throw new HttpError(403, `"${rel}" is outside the workspace`)
  return path
}

// --- Files ----------------------------------------------------------------

const hash = (text: string) => Bun.hash(text).toString(36)

async function listFiles() {
  const out: { path: string; hash: string }[] = []
  for (const e of await readdir(WORKSPACE, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith('.ts')) continue
    const rel = relative(WORKSPACE, join(e.parentPath, e.name)).split(sep).join('/')
    try {
      out.push({ path: rel, hash: hash(await Bun.file(workspacePath(rel)).text()) })
    } catch { /* a name we do not serve, or deleted meanwhile */ }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

async function readText(path: string) {
  const f = Bun.file(path)
  if (!(await f.exists())) throw new HttpError(404, 'No such file')
  return f.text()
}

async function api(req: Request, url: URL): Promise<Response> {
  const route = `${req.method} ${url.pathname.slice('/api'.length)}`
  const q = url.searchParams
  switch (route) {
    case 'GET /info':
      return Response.json({ root: pathToFileURL(WORKSPACE).href, project: pathToFileURL(ROOT).href })
    case 'GET /files':
      return Response.json(await listFiles())
    case 'GET /file': {
      const text = await readText(workspacePath(q.get('path')))
      return Response.json({ text, hash: hash(text) })
    }
    // Source outside the workspace, for "go to definition".
    case 'GET /library': {
      let path: string
      try { path = realpathSync(fileURLToPath(q.get('uri') ?? '')) } catch { throw new HttpError(404, 'No such file') }
      if (!path.endsWith('.ts') || !READ_ONLY.some(d => inside(realpathSync(d), path))) throw new HttpError(403, 'Not readable')
      return Response.json({ text: await readText(path) })
    }
    // `base` is the hash the edit started from; a mismatch means somebody else wrote the file.
    case 'PUT /file': {
      const { path: rel, text, base } = await req.json()
      if (typeof text !== 'string') throw new HttpError(400, 'Missing text')
      const path = workspacePath(rel)
      const now = existsSync(path) ? hash(await readText(path)) : null
      if (now !== (base ?? null) && now !== hash(text)) {
        throw new HttpError(409, now === null ? `${rel} was deleted` : base ? `${rel} changed on disk` : `${rel} already exists`)
      }
      mkdirSync(dirname(path), { recursive: true })
      await Bun.write(path, text)
      return Response.json({ hash: hash(text) })
    }
    case 'POST /rename': {
      const { from, to } = await req.json()
      const a = workspacePath(from), b = workspacePath(to)
      if (!existsSync(a)) throw new HttpError(404, `${from} does not exist`)
      if (existsSync(b) && a.toLowerCase() !== b.toLowerCase()) throw new HttpError(409, `${to} already exists`)
      mkdirSync(dirname(b), { recursive: true })
      await rename(a, b)
      return Response.json({})
    }
    case 'DELETE /file': {
      const path = workspacePath(q.get('path'))
      if (!existsSync(path)) throw new HttpError(404, 'No such file')
      await rm(path)
      return Response.json({})
    }
  }
  throw new HttpError(404, 'Not found')
}

// --- Language server ------------------------------------------------------

type Lsp = { proc?: Subprocess<'pipe', 'pipe', 'inherit'> }
const running = new Set<Subprocess>()

/** Kill a language server and the tsserver processes under it. */
function kill(proc: Subprocess) {
  if (!running.delete(proc)) return
  if (process.platform === 'win32') Bun.spawnSync(['taskkill', '/pid', String(proc.pid), '/t', '/f'], { stdout: 'ignore', stderr: 'ignore' })
  else proc.kill()
}

/** Splits a byte stream into `Content-Length` framed messages. */
export function unframe(onMessage: (json: string) => void) {
  let buf = Buffer.alloc(0)
  return (chunk: Uint8Array) => {
    buf = Buffer.concat([buf, chunk])
    for (;;) {
      const head = buf.indexOf('\r\n\r\n')
      if (head < 0) return
      const len = Number(/content-length: *(\d+)/i.exec(buf.toString('latin1', 0, head))?.[1])
      if (!Number.isFinite(len)) throw new Error('Bad header from language server')
      if (buf.length < head + 4 + len) return
      onMessage(buf.toString('utf8', head + 4, head + 4 + len))
      buf = buf.subarray(head + 4 + len)
    }
  }
}

async function openLsp(ws: ServerWebSocket<Lsp>) {
  const cli = join(ROOT, 'node_modules', 'typescript-language-server', 'lib', 'cli.mjs')
  const proc = Bun.spawn([Bun.which('node') ?? process.execPath, cli, '--stdio'], {
    cwd: WORKSPACE, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit', windowsHide: true,
  })
  ws.data.proc = proc
  running.add(proc)
  const feed = unframe(json => void ws.send(json))
  try {
    for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) feed(chunk)
  } catch (e) {
    console.error('language server:', e)
  }
  kill(proc)
  ws.close(1011, 'Language server stopped')
}

// --- Server ---------------------------------------------------------------

async function serveApp(url: URL) {
  const file = resolve(DIST, '.' + decodeURIComponent(url.pathname))
  if (inside(DIST, file) && (await Bun.file(file).exists())) return new Response(Bun.file(file))
  const index = Bun.file(join(DIST, 'index.html'))
  if (await index.exists()) return new Response(index)
  return new Response('Run `bun run build` first, or use `bun run dev`.', { status: 404 })
}

export function startServer() {
  const server = Bun.serve<Lsp>({
    hostname: '127.0.0.1',
    port: PORT,
    async fetch(req, server) {
      const url = new URL(req.url)
      const isLsp = url.pathname === '/lsp'
      const isApi = url.pathname.startsWith('/api/')
      if (!trusted(req, isLsp || req.method !== 'GET' ? 'write' : isApi ? 'read' : 'page')) return new Response('Forbidden', { status: 403 })
      if (isLsp) return server.upgrade(req, { data: {} }) ? undefined : new Response('Expected a WebSocket', { status: 426 })
      try {
        return isApi ? await api(req, url) : await serveApp(url)
      } catch (e) {
        if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status })
        if (e instanceof SyntaxError || e instanceof URIError) return Response.json({ error: 'Bad request' }, { status: 400 })
        console.error(e)
        return Response.json({ error: 'Could not access the file' }, { status: 500 })
      }
    },
    websocket: {
      maxPayloadLength: 32 * 1024 * 1024,
      idleTimeout: 0,
      open: ws => void openLsp(ws),
      message(ws, msg) {
        const stdin = ws.data.proc?.stdin
        if (!stdin) return
        const body = Buffer.from(msg as string)
        stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
        stdin.write(body)
        stdin.flush()
      },
      close: ws => { if (ws.data.proc) kill(ws.data.proc) },
    },
  })
  return {
    url: `http://localhost:${PORT}`,
    stop() {
      for (const p of [...running]) kill(p)
      server.stop(true)
    },
  }
}

/** Run `stop` once on Ctrl-C (also Ctrl-Break and a closed terminal), then exit. */
export function onExit(stop: () => unknown) {
  let stopping = false
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    process.on(sig, async () => {
      if (stopping) return
      stopping = true
      try { await stop() } finally { process.exit(0) }
    })
  }
}

if (import.meta.main) {
  const server = startServer()
  onExit(server.stop)
  console.log(`not monumental: ${server.url}`)
}
