/**
 * The plan files: one Monaco model per file, kept in step with the disk.
 * Every workspace file has a model, open in a tab or not, so that runs use
 * unsaved text and renames reach every file.
 */
import type { Loc } from '../engine/protocol.ts'
import { monaco, type Model } from './monaco.ts'
import { Store, persisted } from './store.ts'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'conflict' | 'error'
type Doc = { path: string; model: Model; hash: string | null; state: SaveState; error?: string; timer?: number; saving?: Promise<void>
  /** Added since the last look at the disk, whose listing may predate it. */
  fresh?: boolean
  /** A write is on its way, so the disk may be ahead of `hash`. */
  busy?: boolean }

export type FilesView = {
  ready: boolean
  /** Set when the file server cannot be reached. */
  offline: boolean
  files: { path: string; state: SaveState; error?: string }[]
}

async function call<T>(method: string, route: string, body?: unknown): Promise<T> {
  const r = await fetch('/api' + route, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(json.error ?? 'The file server is not running'), { status: r.status })
  return json as T
}

const key = (uri: string | monaco.Uri) => (typeof uri === 'string' ? monaco.Uri.parse(uri) : uri).toString().toLowerCase()
/** Docs whose model is being set from disk, so the change is not an edit. */
const loading = new Set<Doc>()

/** What to open on a first visit. */
export const FIRST_PLAN = '04-build-a-wall.ts'

const NEW_PLAN = `import { Plan } from '@nm/plan'
import { Cmd, defineSite, wallSegment, type SitePlan } from '@nm/site'

export const site = defineSite({
  walls: [wallSegment({ from: { x: 0, y: 0 }, to: { x: 1100, y: 0 }, height: 180 })],
})

const plan: SitePlan = Plan.seq(
  Plan.cmd(Cmd.say('hello')),
)

export default plan
`

class Workspace {
  readonly view = new Store<FilesView>({ ready: false, offline: false, files: [] })
  /** Open tabs, as model URIs. */
  readonly tabs = persisted<string[]>('nm.tabs', [])
  readonly active = persisted<string | null>('nm.active', null)
  readonly breakpoints = new Store<Loc[]>([])
  /** Asks the editor to show a place. */
  readonly reveal = new Store<{ uri: string; range: monaco.IRange; focus: boolean } | null>(null)
  /** Called after a file was edited on disk, saved or opened. */
  onChange: () => void = () => {}
  /** Lets the language server update imports before a file moves. */
  willRename: (from: string, to: string) => Promise<void> = async () => {}

  root = ''
  project = ''
  private docs = new Map<string, Doc>()
  private libraries = new Map<string, Promise<Model | null>>()
  private marks = new Map<string, string[]>()
  /** For files edited since the run started: line at the start of the run -> line now (0: deleted). */
  private runLines = new Map<string, number[]>()

  async start() {
    for (;;) {
      try {
        const info = await call<{ root: string; project: string }>('GET', '/info')
        this.root = monaco.Uri.parse(info.root).toString()
        this.project = monaco.Uri.parse(info.project).toString()
        await this.sync()
        break
      } catch {
        this.publish({ offline: true })
        await new Promise(r => setTimeout(r, 1000))
      }
    }
    for (const l of persisted<Loc[]>('nm.breakpoints', []).get()) this.toggleBreakpoint(l.file, l.line)
    this.breakpoints.subscribe(() => localStorage.setItem('nm.breakpoints', JSON.stringify(this.breakpoints.get())))

    // Reopen last session's tabs, or the first plan.
    const open: string[] = []
    for (const t of this.tabs.get()) if (await this.ensureModel(t)) open.push(t)
    const first = this.docs.has(FIRST_PLAN) ? FIRST_PLAN : [...this.docs.keys()].find(p => !p.startsWith('lib/')) ?? [...this.docs.keys()][0]
    if (!open.length && first) open.push(this.uri(first))
    this.tabs.set(open)
    const a = this.active.get()
    this.active.set(a && open.includes(a) ? a : open[0] ?? null)
    this.publish({ ready: true, offline: false })
    this.onChange()

    const loop = async () => {
      if (!document.hidden) {
        const offline = await this.sync().then(() => false, () => true)
        if (offline !== this.view.get().offline) this.publish({ offline })
      }
      setTimeout(loop, 1000)
    }
    setTimeout(loop, 1000)
    window.addEventListener('pagehide', () => {
      for (const d of this.docs.values()) {
        if (d.state !== 'dirty') continue
        void fetch('/api/file', { method: 'PUT', keepalive: true, body: JSON.stringify({ path: d.path, text: d.model.getValue(), base: d.hash }) })
      }
    })
  }

  // --- Names ---

  uri = (path: string) => monaco.Uri.parse(this.root + '/' + encodeURI(path)).toString()
  /** Workspace-relative path of a URI, or null for library files. */
  path(uri: string | null): string | null {
    if (!uri || !this.root || !key(uri).startsWith(key(this.root) + '/')) return null
    return monaco.Uri.parse(uri).path.slice(monaco.Uri.parse(this.root).path.length + 1)
  }
  /** Name to show for a tab. */
  label(uri: string) {
    const path = this.path(uri)
    if (path) return path
    const full = monaco.Uri.parse(uri).path, project = monaco.Uri.parse(this.project).path + '/'
    return full.toLowerCase().startsWith(project.toLowerCase()) ? full.slice(project.length).replace(/^node_modules\/typescript\/lib\//, '') : full
  }
  model(uri: string): Model | null {
    const k = key(uri)
    return monaco.editor.getModels().find(m => key(m.uri) === k) ?? null
  }

  // --- Disk ---

  /** Pick up what changed on disk. */
  private async sync() {
    const list = await call<{ path: string; hash: string }[]>('GET', '/files')
    let changed = false
    for (const f of list) {
      const d = this.docs.get(f.path)
      if (d && (d.hash === f.hash || d.busy || d.state === 'conflict')) continue
      const before = d?.hash
      const { text, hash } = await call<{ text: string; hash: string }>('GET', '/file?path=' + encodeURIComponent(f.path))
      const now = this.docs.get(f.path)
      if (!now) this.addDoc(f.path, text, hash)
      else if (now !== d || now.busy || now.hash !== before || now.hash === hash) continue // saved or replaced while we were reading
      else if (now.state === 'saved') this.replace(now, text, hash)
      else { this.setState(now, 'conflict', `${f.path} changed on disk`); continue }
      changed = true
    }
    const names = new Set(list.map(f => f.path))
    for (const d of [...this.docs.values()]) {
      if (names.has(d.path) || d.busy || d.state === 'conflict' || d.fresh) continue
      if (d.state === 'saved') { this.drop(d.path); changed = true }
      else this.setState(d, 'conflict', `${d.path} was deleted on disk`)
    }
    for (const d of this.docs.values()) d.fresh = false
    if (changed) { this.publish(); this.onChange() }
  }

  private addDoc(path: string, text: string, hash: string | null): Doc {
    const model = monaco.editor.createModel(text, 'typescript', monaco.Uri.parse(this.uri(path)))
    model.updateOptions({ tabSize: 2, insertSpaces: true })
    const doc: Doc = { path, model, hash, state: 'saved', fresh: true }
    this.docs.set(path, doc)
    model.onDidChangeContent(e => {
      this.shiftRunLines(path, e.changes)
      this.readBreakpoints()
      if (loading.has(doc) || doc.state === 'conflict') return
      this.setState(doc, 'dirty')
      clearTimeout(doc.timer)
      doc.timer = window.setTimeout(() => void this.save(path), 700)
    })
    return doc
  }

  /** Take the text from disk, as an undoable edit of only the part that differs, so breakpoints and the cursor stay put. */
  private replace(d: Doc, disk: string, hash: string) {
    const eol = d.model.getEOL(), text = disk.replace(/\r?\n/g, eol), old = d.model.getValue()
    if (old !== text) {
      let a = 0, b = 0
      const max = Math.min(old.length, text.length)
      while (a < max && old[a] === text[a]) a++
      while (b < max - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++
      const range = monaco.Range.fromPositions(d.model.getPositionAt(a), d.model.getPositionAt(old.length - b))
      loading.add(d)
      d.model.pushEditOperations([], [{ range, text: text.slice(a, text.length - b) }], () => null)
      loading.delete(d)
    }
    d.hash = hash
    this.setState(d, 'saved')
  }

  /** Write a file if it has unsaved edits. One write at a time: the hash of one is the base of the next. */
  save(path: string): Promise<void> {
    const d = this.docs.get(path)
    if (!d) return Promise.resolve()
    clearTimeout(d.timer)
    return (d.saving = (d.saving ?? Promise.resolve()).then(() => this.write(d)))
  }
  private async write(d: Doc) {
    if (d.state !== 'dirty' && d.state !== 'error') return
    const text = d.model.getValue()
    this.setState(d, 'saving')
    d.busy = true
    try {
      const { hash } = await call<{ hash: string }>('PUT', '/file', { path: d.path, text, base: d.hash })
      d.hash = hash
      const current = d.model.isDisposed() || d.model.getValue() === text
      this.setState(d, current ? 'saved' : 'dirty')
      this.onChange()
    } catch (e: any) {
      this.setState(d, e.status === 409 ? 'conflict' : 'error', e.message)
    } finally {
      d.busy = false
    }
  }
  saveAll = () => Promise.all([...this.docs.keys()].map(p => this.save(p)))

  /** Settle a conflict: load what is on disk, or write ours over it. */
  async resolve(path: string, keep: 'disk' | 'mine') {
    const d = this.docs.get(path)
    if (!d) return
    try {
      const disk = await call<{ text: string; hash: string }>('GET', '/file?path=' + encodeURIComponent(path))
        .catch(e => { if (e.status === 404) return null; throw e })
      if (keep === 'mine') {
        d.hash = disk?.hash ?? null
        this.setState(d, 'dirty')
        await this.save(path)
      } else if (disk) this.replace(d, disk.text, disk.hash)
      else { this.drop(path); this.publish() }
    } catch (e: any) {
      this.setState(d, 'conflict', e.message)
    }
  }

  // --- File commands. They throw with a message to show. ---

  async create(path: string) {
    const text = path.startsWith('lib/') ? '' : NEW_PLAN
    const { hash } = await call<{ hash: string }>('PUT', '/file', { path, text })
    if (!this.docs.has(path)) this.addDoc(path, text, hash)
    this.publish()
    await this.open(this.uri(path))
  }
  async rename(from: string, to: string) {
    const d = this.docs.get(from)
    if (from === to || !d) return
    await this.willRename(this.uri(from), this.uri(to))
    await this.saveAll()
    await call('POST', '/rename', { from, to })
    const text = d.model.getValue(), old = this.uri(from), wasActive = this.active.get() === old
    const lines = this.breakpoints.get().filter(b => b.file === from).map(b => b.line)
    const tabs = this.tabs.get().map(t => (t === old ? this.uri(to) : t))
    this.drop(from)
    const n = this.addDoc(to, text, d.hash)
    // Unsaved text (typed meanwhile, or that could not be written) is still unsaved.
    if (d.state === 'conflict') this.setState(n, 'conflict', d.error)
    else if (d.state !== 'saved') {
      this.setState(n, 'dirty')
      void this.save(to)
    }
    for (const l of lines) this.toggleBreakpoint(to, l)
    this.tabs.set(tabs)
    if (wasActive) this.active.set(this.uri(to))
    this.publish()
    this.onChange()
  }
  async remove(path: string) {
    await call('DELETE', '/file?path=' + encodeURIComponent(path))
    this.drop(path)
    this.publish()
    this.onChange()
  }
  private drop(path: string) {
    const d = this.docs.get(path)
    if (!d) return
    clearTimeout(d.timer)
    this.docs.delete(path)
    this.marks.delete(path)
    this.close(this.uri(path))
    d.model.dispose()
    this.readBreakpoints()
  }

  // --- Tabs ---

  /** The model for a URI, fetching library source when needed. Null if it cannot be read. */
  ensureModel(uri: string): Promise<Model | null> {
    const m = this.model(uri)
    if (m) return Promise.resolve(m)
    if (this.path(uri)) return Promise.resolve(null)
    const k = key(uri)
    let p = this.libraries.get(k)
    if (!p) {
      p = call<{ text: string }>('GET', '/library?uri=' + encodeURIComponent(uri))
        .then(r => this.model(uri) ?? monaco.editor.createModel(r.text, 'typescript', monaco.Uri.parse(uri)), () => null)
        .finally(() => this.libraries.delete(k))
      this.libraries.set(k, p)
    }
    return p
  }
  async open(uri: string, range?: monaco.IRange, focus = true) {
    const m = await this.ensureModel(uri)
    if (!m) return false
    const id = m.uri.toString()
    if (!this.tabs.get().includes(id)) this.tabs.set([...this.tabs.get(), id])
    if (this.active.get() !== id) this.active.set(id)
    if (range) this.reveal.set({ uri: id, range, focus })
    this.onChange()
    return true
  }
  /** The plan file being opened to show a step, rather than because the user went there. */
  steppingTo: string | null = null
  /** Show a place in a plan, given as a line of the run. */
  openLoc(loc: Loc) {
    this.steppingTo = loc.file
    const line = this.lineNow(loc) || loc.line
    void this.open(this.uri(loc.file), { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 }, false)
  }
  close(uri: string) {
    const tabs = this.tabs.get(), i = tabs.indexOf(uri)
    if (i < 0) return
    const rest = tabs.filter(t => t !== uri)
    this.tabs.set(rest)
    if (this.active.get() === uri) this.active.set(rest[Math.min(i, rest.length - 1)] ?? null)
  }

  // --- Runs ---

  /** The text to run, unsaved edits included. */
  sources = (): Record<string, string> => Object.fromEntries([...this.docs.values()].map(d => [d.path, d.model.getValue()]))
  /** From here on, lines are tracked relative to the text as it is now. */
  markRun = () => this.runLines.clear()

  private shiftRunLines(path: string, changes: readonly monaco.editor.IModelContentChange[]) {
    for (const { range: r, text } of changes) {
      const { startLineNumber: s, endLineNumber: e } = r
      const delta = text.split('\n').length - 1 - (e - s)
      if (!delta) continue
      let map = this.runLines.get(path)
      if (!map) this.runLines.set(path, (map = Array.from({ length: 5000 }, (_, i) => i)))
      // Typing Enter at the start of a line moves that line down too.
      const from = r.startColumn === 1 && s === e ? e - 1 : e
      for (let i = 1; i < map.length; i++) {
        const l = map[i]
        if (l > from) map[i] = l + delta
        else if (l > s) map[i] = 0
      }
    }
  }
  /** Where a line of the running plan is in the text now. 0 if it was deleted. */
  lineNow = (l: Loc) => this.runLines.get(l.file)?.[l.line] ?? l.line
  /** The other way round: breakpoints as lines of the running plan. */
  runBreakpoints = (): Loc[] =>
    this.breakpoints.get().flatMap(({ file, line }) => {
      const map = this.runLines.get(file)
      const at = map ? map.indexOf(line, 1) : line
      return at > 0 ? [{ file, line: at }] : []
    })

  // --- Breakpoints ---

  toggleBreakpoint(path: string, line: number) {
    const d = this.docs.get(path)
    if (!d || line < 1 || line > d.model.getLineCount()) return
    const ids = this.marks.get(path) ?? []
    const here = ids.filter(id => d.model.getDecorationRange(id)?.startLineNumber === line)
    if (here.length) {
      d.model.deltaDecorations(here, [])
      this.marks.set(path, ids.filter(id => !here.includes(id)))
    } else {
      const added = d.model.deltaDecorations([], [{
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: 'breakpoint',
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          overviewRuler: { color: '#8fa6ff', position: monaco.editor.OverviewRulerLane.Left },
        },
      }])
      this.marks.set(path, [...ids, ...added])
    }
    this.readBreakpoints()
  }
  private readBreakpoints() {
    const seen = new Set<string>(), out: Loc[] = []
    for (const [file, ids] of this.marks) for (const id of ids) {
      const line = this.docs.get(file)?.model.getDecorationRange(id)?.startLineNumber
      if (!line || seen.has(file + ':' + line)) continue
      seen.add(file + ':' + line)
      out.push({ file, line })
    }
    if (JSON.stringify(out) !== JSON.stringify(this.breakpoints.get())) this.breakpoints.set(out)
  }

  // --- View ---

  private setState(d: Doc, state: SaveState, error?: string) {
    if (d.state === state && d.error === error) return
    d.state = state
    d.error = error
    this.publish()
  }
  private publish(patch: Partial<FilesView> = {}) {
    const files = [...this.docs.values()].map(d => ({ path: d.path, state: d.state, error: d.error }))
    files.sort((a, b) => Number(a.path.includes('/')) - Number(b.path.includes('/')) || a.path.localeCompare(b.path))
    this.view.set({ ...this.view.get(), files, ...patch })
  }
}

export const workspace = new Workspace()
