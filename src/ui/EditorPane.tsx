import { Button } from '@base-ui/react/button'
// @ts-expect-error Internal to Monaco, without types.
import { InMemoryStorageService } from 'monaco-editor/platform/storage/common/storage.js'
import { PanelLeft, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { Toggle } from '@base-ui/react/toggle'
import type { Loc } from '../engine/protocol.ts'
import { FileList } from './FileList.tsx'
import { Icon, Tip } from './kit.tsx'
import { lspState } from './lsp.ts'
import { monaco } from './monaco.ts'
import { askedToRun, client, following, lookAround } from './session.ts'
import { Store, persisted, throttled, useSelect, useStore } from './store.ts'
import { workspace } from './workspace.ts'

const showFiles = persisted('nm.files', true)
const cursor = new Store({ lineNumber: 1, column: 1 })

export function EditorPane() {
  const files = useStore(showFiles)
  return (
    <section className="pane editor-pane" aria-label="Editor">
      <Tabs />
      <Banner />
      <Group orientation="horizontal" className="fill">
        {files && <>
          <Panel id="files" defaultSize={196} minSize={110} maxSize="45%" groupResizeBehavior="preserve-pixel-size"><FileList /></Panel>
          <Separator className="sep-v" aria-label="Resize file list" />
        </>}
        <Panel id="code" className="code"><Code /></Panel>
      </Group>
      <StatusBar />
    </section>
  )
}

function Tabs() {
  const tabs = useStore(workspace.tabs), active = useStore(workspace.active), { files, ready } = useStore(workspace.view)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active])
  return (
    <div className="file-tabs">
      <Tip text="Show files">
        <Toggle className="icon-button" aria-label="Show files" pressed={useStore(showFiles)} onPressedChange={v => showFiles.set(v)}><Icon of={PanelLeft} /></Toggle>
      </Tip>
      <div className="file-tab-list" ref={list}>
        {ready && tabs.map(uri => {
          const path = workspace.path(uri), label = workspace.label(uri)
          const state = files.find(f => f.path === path)?.state ?? 'saved'
          return (
            <div key={uri} className="file-tab" data-active={uri === active || undefined} onAuxClick={e => e.button === 1 && workspace.close(uri)}>
              <button type="button" aria-current={uri === active || undefined} onClick={() => void workspace.open(uri)}>
                {label}{!path && <span className="tab-note">read-only</span>}
              </button>
              <button type="button" className="tab-close" aria-label={`Close ${label}${state === 'saved' ? '' : ' (not saved yet)'}`} onClick={() => workspace.close(uri)}>
                <span className={state === 'saved' || state === 'saving' ? 'tab-x' : 'tab-x unsaved'}><Icon of={X} /></span>
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** What stops the open plan from running, or from being saved. */
function Banner() {
  const error = useStore(client.buildError), asked = useStore(askedToRun)
  // While typing, a half-written plan only gets the note on its line.
  const build = error && (asked || !error.loc) ? error : null
  const { files } = useStore(workspace.view)
  const conflict = files.find(f => f.state === 'conflict'), failed = files.find(f => f.state === 'error')
  return <>
    {build && (
      <div className="banner" role="alert">
        <span className="banner-text">{build.message}</span>
        {build.loc && <Button className="button" onClick={() => workspace.openLoc(build.loc!)}>{build.loc.file}:{build.loc.line}</Button>}
      </div>
    )}
    {conflict && (
      <div className="banner warn" role="alert">
        <span className="banner-text">{conflict.error}, and you have unsaved edits.</span>
        <Button className="button" onClick={() => void workspace.resolve(conflict.path, 'disk')}>Discard my edits</Button>
        <Button className="button" onClick={() => void workspace.resolve(conflict.path, 'mine')}>Overwrite with mine</Button>
      </div>
    )}
    {failed && (
      <div className="banner" role="alert">
        <span className="banner-text">Could not save {failed.path}: {failed.error}</span>
        <Button className="button" onClick={() => void workspace.save(failed.path)}>Try again</Button>
      </div>
    )}
  </>
}

function Code() {
  const host = useRef<HTMLDivElement>(null)
  const active = useStore(workspace.active), { ready } = useStore(workspace.view)
  useEffect(() => mountEditor(host.current!), [])
  return <>
    <div ref={host} className="monaco" />
    {ready && !active && <p className="empty over">Open a file to edit it.</p>}
  </>
}

// Monaco keeps its small preferences here. Start with the docs next to suggestions open.
const storage = new InMemoryStorageService()
storage.store('expandSuggestionDocs', true, 0, 0)

/** Where and why the last run failed. */
function runFailure() {
  const f = client.frame.get()
  if (f?.status !== 'failed') return null
  const e = client.trace.get().log.findLast(e => e.runId === f.runId && e.status === 'failed' && e.loc)
  return e ? { loc: e.loc, message: e.error ?? 'failed' } : null
}

/** Everything about the editor widget lives here; React only gives it a place. */
function mountEditor(host: HTMLElement) {
  const editor = monaco.editor.create(host, {
    model: null, theme: 'site', automaticLayout: true, glyphMargin: true, fixedOverflowWidgets: true,
    fontFamily: "'IBM Plex Mono', Consolas, monospace", fontSize: 13, lineHeight: 20, fontLigatures: false,
    minimap: { enabled: false }, scrollBeyondLastLine: false, renderLineHighlight: 'line', smoothScrolling: false,
    lineNumbersMinChars: 3, folding: true, padding: { top: 6 }, tabSize: 2, 'semanticHighlighting.enabled': true,
    suggest: { showStatusBar: true, preview: false }, stickyScroll: { enabled: false }, quickSuggestions: { strings: true, other: true, comments: false },
    ariaLabel: 'Plan source', overviewRulerBorder: false, wordBasedSuggestions: 'off',
  }, { storageService: storage })
  const views = new Map<string, monaco.editor.ICodeEditorViewState | null>()
  let shown: string | null = null
  const subs: { dispose(): void }[] = []
  const on = <T,>(s: Store<T>, f: () => void) => { subs.push({ dispose: s.subscribe(f) }); f() }

  const activeLines = editor.createDecorationsCollection(), buildLine = editor.createDecorationsCollection()
  let painted = ''
  const paintActive = () => {
    const f = client.frame.get(), path = workspace.path(shown)
    const locs: Loc[] = path && f && (f.status === 'running' || f.status === 'paused') ? f.active.filter(l => l.file === path) : []
    const lines = [...new Set(locs.map(workspace.lineNow))].filter(l => l > 0)
    const key = shown + ':' + lines.join()
    if (key === painted) return
    painted = key
    activeLines.set(lines.map(l => ({
      range: new monaco.Range(l, 1, l, 1),
      options: { isWholeLine: true, className: 'active-line', overviewRuler: { color: '#ff4b1f', position: monaco.editor.OverviewRulerLane.Full } },
    })))
  }
  const paintBuild = () => {
    const e = client.buildError.get() ?? runFailure(), path = workspace.path(shown), model = editor.getModel()
    // Before a run, leave what the language server also marks to its squiggle.
    const known = !!client.buildError.get() && !askedToRun.get() && monaco.editor.getModelMarkers({ resource: model?.uri }).some(m => m.severity === monaco.MarkerSeverity.Error)
    if (known || !e?.loc || !model || e.loc.file !== path) return buildLine.clear()
    const line = workspace.lineNow(e.loc)
    if (line < 1 || line > model.getLineCount()) return buildLine.clear()
    buildLine.set([{
      range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)),
      options: { isWholeLine: true, className: 'error-line', after: { content: '  ' + e.message.split('\n')[0].slice(0, 160), inlineClassName: 'error-inline' }, showIfCollapsed: true },
    }])
  }
  on(workspace.active, () => {
    if (!workspace.view.get().ready) return
    const uri = workspace.active.get()
    if (uri === shown && editor.getModel()) return
    if (shown) views.set(shown, editor.saveViewState())
    shown = uri
    const m = uri ? workspace.model(uri) : null
    editor.setModel(m)
    editor.updateOptions({ readOnly: !workspace.path(uri), readOnlyMessage: { value: 'This file is read-only' } })
    if (uri && views.get(uri)) editor.restoreViewState(views.get(uri)!)
    paintActive()
    paintBuild()
    if (workspace.path(uri) !== workspace.steppingTo) lookAround()
    workspace.steppingTo = null
  })
  // The first model appears once the files are in.
  on(workspace.view, () => { if (workspace.view.get().ready && !editor.getModel() && workspace.active.get()) workspace.active.set(workspace.active.get()) })
  on(client.frame, paintActive)
  on(client.buildError, paintBuild)
  let failedRun = 0
  on(client.trace, () => {
    const f = client.frame.get(), now = f?.status === 'failed' ? f.runId : 0
    if (now !== failedRun) { failedRun = now; paintBuild() }
  })
  on(askedToRun, paintBuild)
  subs.push(monaco.editor.onDidChangeMarkers(paintBuild))

  // Keep the running step in view. Slower than frames, so that it can be read.
  let target = '', lastTick = -1, shownAt = -Infinity
  const followStep = () => {
    const f = client.frame.get()
    if (!f || !following.get() || f.simulating || (f.status !== 'running' && f.status !== 'paused')) return void (target = '')
    // A place picked in the log stays in view until time moves on from there.
    if (f.tick !== lastTick && performance.now() - shownAt > 600) shownAt = -Infinity
    lastTick = f.tick
    if (shownAt > 0) return
    const here = workspace.path(shown)
    const at = f.active.map(l => ({ file: l.file, line: workspace.lineNow(l) })).filter(l => l.line > 0)
    const visible = editor.getVisibleRanges()
    // Cranes work at the same time: stay with the one in view rather than jump between them.
    if (at.some(l => l.file === here && visible.some(r => l.line >= r.startLineNumber && l.line <= r.endLineNumber))) return void (target = '')
    const next = at.find(l => l.file === here) ?? at[0]
    if (!next || target === `${next.file}:${next.line}`) return
    target = `${next.file}:${next.line}`
    if (next.file === here) return editor.revealLineInCenter(next.line)
    // What is typed now must not end up in the other file.
    if (editor.hasWidgetFocus()) (document.activeElement as HTMLElement | null)?.blur()
    const uri = workspace.uri(next.file)
    workspace.steppingTo = next.file
    void workspace.open(uri).then(() => { if (workspace.path(shown) === next.file && following.get()) editor.revealLineInCenter(next.line) })
  }
  on(throttled(client.frame, 4), followStep)
  on(following, followStep)
  const wheel = () => lookAround()
  // Capture: the editor keeps wheel events to itself.
  host.addEventListener('wheel', wheel, { passive: true, capture: true })
  subs.push(
    { dispose: () => host.removeEventListener('wheel', wheel, { capture: true }) },
    editor.onMouseDown(e => { if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) lookAround() }),
    editor.onKeyDown(e => {
      const command = e.ctrlKey || e.metaKey || e.altKey || /^(F\d+|Control|Shift|Alt|Meta)$/.test(e.browserEvent.key)
      if (!command) lookAround()
    }),
  )
  on(workspace.reveal, () => {
    const r = workspace.reveal.get()
    if (r) shownAt = performance.now()
    if (!r || r.uri !== shown) return
    editor.setPosition({ lineNumber: r.range.startLineNumber, column: r.range.startColumn })
    editor.revealRangeInCenterIfOutsideViewport(r.range)
    if (r.focus) editor.focus()
  })

  const T = monaco.editor.MouseTargetType
  const hint = editor.createDecorationsCollection()
  const inGutter = (t: monaco.editor.IMouseTarget) => (t.type === T.GUTTER_GLYPH_MARGIN ? t.position?.lineNumber : undefined)
  subs.push(
    editor.onMouseDown(e => {
      const line = inGutter(e.target), path = workspace.path(shown)
      if (line && path && e.event.leftButton) workspace.toggleBreakpoint(path, line)
    }),
    editor.onMouseMove(e => {
      const line = workspace.path(shown) ? inGutter(e.target) : undefined
      hint.set(line ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'breakpoint-hint' } }] : [])
    }),
    editor.onMouseLeave(() => hint.clear()),
    editor.onDidChangeCursorPosition(e => cursor.set(e.position)),
    editor.addAction({
      id: 'nm.breakpoint', label: 'Toggle Breakpoint', keybindings: [monaco.KeyCode.F9], contextMenuGroupId: 'navigation',
      run: e => { const path = workspace.path(shown); if (path) workspace.toggleBreakpoint(path, e.getPosition()!.lineNumber) },
    }),
    monaco.editor.registerEditorOpener({
      openCodeEditor(_source, resource, at) {
        const range = !at ? undefined : 'startLineNumber' in at ? at : { startLineNumber: at.lineNumber, startColumn: at.column, endLineNumber: at.lineNumber, endColumn: at.column }
        return workspace.open(resource.toString(), range)
      },
    }),
  )
  if (import.meta.env.DEV) Object.assign(window, { editor })
  return () => { subs.forEach(s => s.dispose()); editor.dispose() }
}

const LSP = { starting: 'TypeScript starting', ready: 'TypeScript', reconnecting: 'TypeScript reconnecting' }

function StatusBar() {
  const lsp = useStore(lspState), at = useStore(cursor), active = useStore(workspace.active)
  const { files, offline } = useStore(workspace.view)
  const stops = useSelect(workspace.breakpoints, b => b.length)
  const [problems, setProblems] = useState({ errors: 0, warnings: 0 })
  useEffect(() => {
    const count = () => {
      const all = monaco.editor.getModelMarkers({}).filter(m => workspace.path(m.resource.toString()))
      setProblems({ errors: all.filter(m => m.severity === 8).length, warnings: all.filter(m => m.severity === 4).length })
    }
    const d = monaco.editor.onDidChangeMarkers(count)
    return () => d.dispose()
  }, [])
  const file = files.find(f => f.path === workspace.path(active))
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  return (
    <div className="editor-status">
      <span className={`lsp ${lsp}`} role="status">{LSP[lsp]}</span>
      <Button className={`quiet ${problems.errors ? 'bad' : ''}`} onClick={() => {
        const m = monaco.editor.getModelMarkers({}).filter(m => m.severity >= 4 && workspace.path(m.resource.toString())).sort((a, b) => b.severity - a.severity)[0]
        if (m) void workspace.open(m.resource.toString(), m)
      }}>{plural(problems.errors, 'error')}{problems.warnings > 0 && `, ${plural(problems.warnings, 'warning')}`}</Button>
      {stops > 0 && <span>{plural(stops, 'breakpoint')}</span>}
      <span className="push">{offline ? 'File server is not running' : file ? { saved: 'Saved', dirty: 'Unsaved', saving: 'Saving', conflict: 'Changed on disk', error: 'Not saved' }[file.state] : ''}</span>
      <span className="position">{at.lineNumber}:{at.column}</span>
    </div>
  )
}
