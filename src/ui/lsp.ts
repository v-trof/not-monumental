/**
 * Connects Monaco to typescript-language-server over a WebSocket.
 *
 * Monaco 0.58 ships an LSP client, but it cannot reconnect, sends no project
 * root, throws on definitions in files that are not open, and inserts
 * completions without replacing the typed word. This one covers what
 * TypeScript needs.
 */
import { monaco, type Model } from './monaco.ts'
import { Store } from './store.ts'
import { workspace } from './workspace.ts'

export type LspState = 'starting' | 'ready' | 'reconnecting'
export const lspState = new Store<LspState>('starting')

type Pos = { line: number; character: number }
type Rng = { start: Pos; end: Pos }
type TextEdit = { range: Rng; newText: string }
type WorkspaceEdit = { changes?: Record<string, TextEdit[]>; documentChanges?: { textDocument?: { uri: string }; edits?: TextEdit[] }[] }
type Command = { title: string; command: string; arguments?: unknown[] }

const L = monaco.languages
const LANG = 'typescript'
const OWNER = 'typescript'

const pos = (p: monaco.IPosition): Pos => ({ line: p.lineNumber - 1, character: p.column - 1 })
const rng = (r: monaco.IRange): Rng => ({
  start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
  end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
})
const unrng = (r: Rng): monaco.IRange => ({
  startLineNumber: r.start.line + 1, startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1, endColumn: r.end.character + 1,
})
const edit = (e: TextEdit) => ({ range: unrng(e.range), text: e.newText })
const at = (m: Model, p: monaco.IPosition) => ({ textDocument: { uri: m.uri.toString() }, position: pos(p) })
const markdown = (d: any): monaco.IMarkdownString | undefined =>
  !d ? undefined
    : typeof d === 'string' ? { value: d }
    : d.language ? { value: '```' + d.language + '\n' + d.value + '\n```' }
    : { value: d.value }

// --- Connection -----------------------------------------------------------

class Connection {
  private nextId = 1
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  caps: any = {}
  constructor(private ws: WebSocket, private onNote: (method: string, params: any) => void) {
    ws.onmessage = async e => {
      const m = JSON.parse(e.data)
      if (m.method && m.id !== undefined) this.post({ id: m.id, result: await answer(m.method, m.params) })
      else if (m.method) this.onNote(m.method, m.params)
      else {
        const w = this.waiting.get(m.id)
        this.waiting.delete(m.id)
        if (m.error) w?.no(new Error(m.error.message))
        else w?.ok(m.result)
      }
    }
  }
  private post(m: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ jsonrpc: '2.0', ...m }))
  }
  notify(method: string, params: unknown) { this.post({ method, params }) }
  request<T = any>(method: string, params: unknown, token?: monaco.CancellationToken): Promise<T> {
    const id = this.nextId++
    return new Promise((ok, no) => {
      this.waiting.set(id, { ok, no })
      this.post({ id, method, params })
      token?.onCancellationRequested(() => this.notify('$/cancelRequest', { id }))
    })
  }
  fail() {
    for (const w of this.waiting.values()) w.no(new Error('Language server disconnected'))
    this.waiting.clear()
  }
}

let conn: Connection | null = null

/** Requests from the server to us. */
async function answer(method: string, params: any) {
  if (method === 'workspace/configuration') return params.items.map(() => null)
  if (method === 'workspace/applyEdit') {
    try {
      await applyEdit(params.edit)
      return { applied: true }
    } catch (e: any) { return { applied: false, failureReason: e.message } }
  }
  return null
}

/** Ask the server; null while it is away or when it has no answer. */
async function ask<T = any>(method: string, params: unknown, token?: monaco.CancellationToken): Promise<T | null> {
  if (!conn || lspState.get() !== 'ready') return null
  try { return await conn.request<T>(method, params, token) } catch { return null }
}

export function startLsp() {
  registerProviders()
  const synced = new Map<Model, monaco.IDisposable>()

  const openModel = (m: Model) => {
    if (m.getLanguageId() !== LANG || m.uri.scheme !== 'file' || synced.has(m) || !conn) return
    const uri = m.uri.toString()
    conn.notify('textDocument/didOpen', { textDocument: { uri, languageId: LANG, version: m.getVersionId(), text: m.getValue() } })
    const subs = [
      m.onDidChangeContent(e => conn?.notify('textDocument/didChange', {
        textDocument: { uri, version: m.getVersionId() },
        contentChanges: e.isFlush ? [{ text: m.getValue() }] : e.changes.map(c => ({ range: rng(c.range), text: c.text })),
      })),
      m.onWillDispose(() => {
        conn?.notify('textDocument/didClose', { textDocument: { uri } })
        closeModel(m)
      }),
    ]
    synced.set(m, { dispose: () => subs.forEach(s => s.dispose()) })
  }
  const closeModel = (m: Model) => { synced.get(m)?.dispose(); synced.delete(m) }

  let delay = 500
  const connect = () => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/lsp`)
    const c = new Connection(ws, (method, params) => {
      if (method !== 'textDocument/publishDiagnostics') return
      const m = workspace.model(params.uri)
      // Only plans: library files are read-only, so problems there are not for the user to fix.
      if (m && workspace.path(params.uri)) monaco.editor.setModelMarkers(m, OWNER, params.diagnostics.map(marker))
    })
    ws.onopen = async () => {
      try {
        const r = await c.request('initialize', {
          processId: null,
          rootUri: workspace.root,
          workspaceFolders: [{ uri: workspace.root, name: 'workspace' }],
          capabilities: CAPABILITIES,
          initializationOptions: {
            hostInfo: 'not monumental', disableAutomaticTypingAcquisition: true,
            tsserver: { path: monaco.Uri.parse(workspace.project + '/node_modules/typescript/lib/tsserver.js').fsPath },
            preferences: {
              includeCompletionsForModuleExports: true, includeCompletionsWithInsertText: true,
              quotePreference: 'single',
            },
          },
        })
        c.caps = r.capabilities
        c.notify('initialized', {})
        c.notify('workspace/didChangeConfiguration', { settings: {
          typescript: { format: { semicolons: 'remove', indentSize: 2, tabSize: 2, convertTabsToSpaces: true } },
          completions: { completeFunctionCalls: false },
        } })
        conn = c
        for (const m of monaco.editor.getModels()) openModel(m)
        delay = 500
        lspState.set('ready')
      } catch { ws.close() }
    }
    ws.onclose = () => {
      if (conn === c) conn = null
      c.fail()
      for (const m of [...synced.keys()]) closeModel(m)
      lspState.set('reconnecting')
      setTimeout(connect, delay)
      delay = Math.min(delay * 2, 8000)
    }
  }
  monaco.editor.onDidCreateModel(openModel)
  connect()

  workspace.willRename = async (from, to) => {
    const e = await ask<WorkspaceEdit>('workspace/willRenameFiles', { files: [{ oldUri: from, newUri: to }] })
    if (e) await applyEdit(e)
  }
}

const CAPABILITIES = {
  workspace: { applyEdit: true, configuration: true, workspaceFolders: true, workspaceEdit: { documentChanges: true }, fileOperations: { willRename: true } },
  textDocument: {
    synchronization: {},
    publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
    completion: {
      contextSupport: true,
      completionItem: {
        snippetSupport: true, commitCharactersSupport: false, deprecatedSupport: true, preselectSupport: true, insertReplaceSupport: true,
        documentationFormat: ['markdown', 'plaintext'], tagSupport: { valueSet: [1] }, labelDetailsSupport: true,
        resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
      },
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: { contextSupport: true, signatureInformation: { documentationFormat: ['markdown'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    references: {}, documentHighlight: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    rename: { prepareSupport: true },
    formatting: {}, rangeFormatting: {},
    codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'source'] } } },
    semanticTokens: {
      requests: { full: true }, formats: ['relative'], tokenModifiers: [],
      tokenTypes: ['class', 'enum', 'interface', 'namespace', 'typeParameter', 'type', 'parameter', 'variable', 'enumMember', 'property', 'function', 'member'],
    },
  },
}

const SEVERITY = [0, monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Info, monaco.MarkerSeverity.Hint]
const marker = (d: any): monaco.editor.IMarkerData => ({
  ...unrng(d.range), message: d.message, severity: SEVERITY[d.severity ?? 1], source: 'ts', code: d.code === undefined ? undefined : String(d.code), tags: d.tags,
  relatedInformation: d.relatedInformation?.map((i: any) => ({ ...unrng(i.location.range), resource: monaco.Uri.parse(i.location.uri), message: i.message })),
})

// --- Edits ----------------------------------------------------------------

/** Checks that an edit stays in files we may write. */
function toEdits(e: WorkspaceEdit): monaco.languages.WorkspaceEdit {
  const files: [string, TextEdit[]][] = [
    ...Object.entries(e.changes ?? {}),
    ...(e.documentChanges ?? []).flatMap(c => (c.textDocument && c.edits ? [[c.textDocument.uri, c.edits] as [string, TextEdit[]]] : [])),
  ]
  return {
    edits: files.flatMap(([uri, edits]) => {
      const m = workspace.path(uri) ? workspace.model(uri) : null
      if (!m) throw new Error(`This is also used in ${workspace.label(uri)}, which is read-only`)
      return edits.map(t => ({ resource: m.uri, versionId: undefined, textEdit: edit(t) }))
    }),
  }
}
async function applyEdit(e: WorkspaceEdit) {
  const byModel = new Map<Model, { range: monaco.IRange; text: string }[]>()
  for (const x of toEdits(e).edits as monaco.languages.IWorkspaceTextEdit[]) {
    const m = workspace.model(x.resource.toString())!
    byModel.set(m, [...(byModel.get(m) ?? []), x.textEdit])
  }
  for (const [m, edits] of byModel) {
    m.pushStackElement()
    m.pushEditOperations([], edits, () => null)
    m.pushStackElement()
  }
}

// --- Providers ------------------------------------------------------------

// LSP CompletionItemKind (from 1) in Monaco's terms.
const K = L.CompletionItemKind
const KINDS = [K.Text, K.Text, K.Method, K.Function, K.Constructor, K.Field, K.Variable, K.Class, K.Interface, K.Module, K.Property, K.Unit, K.Value,
  K.Enum, K.Keyword, K.Snippet, K.Color, K.File, K.Reference, K.Folder, K.EnumMember, K.Constant, K.Struct, K.Event, K.Operator, K.TypeParameter]

/** Locations whose files we can show; loads their models, which Monaco needs to jump or peek. */
async function locations(r: any): Promise<monaco.languages.LocationLink[]> {
  const list = !r ? [] : Array.isArray(r) ? r : [r]
  const out = await Promise.all(list.map(async (l: any) => {
    const m = await workspace.ensureModel(l.targetUri ?? l.uri)
    return m && {
      uri: m.uri, range: unrng(l.targetRange ?? l.range),
      targetSelectionRange: l.targetSelectionRange && unrng(l.targetSelectionRange),
      originSelectionRange: l.originSelectionRange && unrng(l.originSelectionRange),
    }
  }))
  return out.filter(l => l !== null)
}

function registerProviders() {
  type Item = monaco.languages.CompletionItem & { lsp: any }

  L.registerCompletionItemProvider(LANG, {
    triggerCharacters: ['.', '"', "'", '/', '@', '<'],
    async provideCompletionItems(m, p, ctx, token) {
      const r = await ask('textDocument/completion', {
        ...at(m, p),
        context: { triggerKind: ctx.triggerKind + 1, triggerCharacter: ctx.triggerCharacter },
      }, token)
      if (!r) return { suggestions: [] }
      const word = m.getWordUntilPosition(p), end = m.getWordAtPosition(p)?.endColumn ?? p.column
      const insert = new monaco.Range(p.lineNumber, word.startColumn, p.lineNumber, p.column)
      const fallback = { insert, replace: insert.setEndPosition(p.lineNumber, Math.max(end, p.column)) }
      const defaults = r.itemDefaults ?? {}
      return {
        incomplete: r.isIncomplete,
        suggestions: (r.items ?? r).map((i: any): Item => {
          const e = i.textEdit
          return {
            lsp: i,
            label: i.labelDetails ? { label: i.label, detail: i.labelDetails.detail, description: i.labelDetails.description } : i.label,
            kind: KINDS[i.kind ?? 1],
            insertText: e?.newText ?? i.insertText ?? i.label,
            insertTextRules: (i.insertTextFormat ?? defaults.insertTextFormat) === 2 ? L.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range: !e ? fallback : e.range ? unrng(e.range) : { insert: unrng(e.insert), replace: unrng(e.replace) },
            detail: i.detail, documentation: markdown(i.documentation), sortText: i.sortText, filterText: i.filterText, preselect: i.preselect, tags: i.tags,
            additionalTextEdits: i.additionalTextEdits?.map(edit),
          }
        }),
      }
    },
    async resolveCompletionItem(item, token) {
      const r = await ask('completionItem/resolve', (item as Item).lsp, token)
      if (!r) return item
      return { ...item, detail: r.detail ?? item.detail, documentation: markdown(r.documentation) ?? item.documentation, additionalTextEdits: r.additionalTextEdits?.map(edit) ?? item.additionalTextEdits }
    },
  })

  L.registerHoverProvider(LANG, {
    async provideHover(m, p, token) {
      const r = await ask('textDocument/hover', at(m, p), token)
      if (!r?.contents) return null
      const contents = (Array.isArray(r.contents) ? r.contents : [r.contents]).map(markdown).filter(Boolean)
      return { contents, range: r.range && unrng(r.range) }
    },
  })

  L.registerSignatureHelpProvider(LANG, {
    signatureHelpTriggerCharacters: ['(', ',', '<'],
    signatureHelpRetriggerCharacters: [')'],
    async provideSignatureHelp(m, p, token, ctx) {
      const r = await ask('textDocument/signatureHelp', {
        ...at(m, p),
        context: { triggerKind: ctx.triggerKind, triggerCharacter: ctx.triggerCharacter, isRetrigger: ctx.isRetrigger },
      }, token)
      if (!r?.signatures?.length) return null
      return {
        value: {
          activeSignature: r.activeSignature ?? 0, activeParameter: r.activeParameter ?? 0,
          signatures: r.signatures.map((s: any) => ({
            label: s.label, documentation: markdown(s.documentation), activeParameter: s.activeParameter,
            parameters: (s.parameters ?? []).map((q: any) => ({ label: q.label, documentation: markdown(q.documentation) })),
          })),
        },
        dispose() {},
      }
    },
  })

  L.registerDefinitionProvider(LANG, { provideDefinition: async (m, p, t) => locations(await ask('textDocument/definition', at(m, p), t)) })
  L.registerTypeDefinitionProvider(LANG, { provideTypeDefinition: async (m, p, t) => locations(await ask('textDocument/typeDefinition', at(m, p), t)) })
  L.registerReferenceProvider(LANG, {
    provideReferences: async (m, p, ctx, t) =>
      locations(await ask('textDocument/references', { ...at(m, p), context: { includeDeclaration: ctx.includeDeclaration } }, t)),
  })
  L.registerDocumentHighlightProvider(LANG, {
    provideDocumentHighlights: async (m, p, t) =>
      ((await ask<any[]>('textDocument/documentHighlight', at(m, p), t)) ?? []).map(h => ({ range: unrng(h.range), kind: (h.kind ?? 1) - 1 })),
  })
  const symbol = (s: any): monaco.languages.DocumentSymbol => ({
    name: s.name, detail: s.detail ?? '', kind: s.kind - 1, tags: s.tags ?? [],
    range: unrng(s.range), selectionRange: unrng(s.selectionRange), children: s.children?.map(symbol),
  })
  L.registerDocumentSymbolProvider(LANG, {
    provideDocumentSymbols: async (m, t) => ((await ask<any[]>('textDocument/documentSymbol', { textDocument: { uri: m.uri.toString() } }, t)) ?? []).map(symbol),
  })

  L.registerRenameProvider(LANG, {
    async resolveRenameLocation(m, p, t) {
      const r = await ask('textDocument/prepareRename', at(m, p), t)
      if (!r) return { range: new monaco.Range(1, 1, 1, 1), text: '', rejectReason: 'This cannot be renamed' }
      const range = unrng(r.range ?? r)
      return { range, text: r.placeholder ?? m.getValueInRange(range) }
    },
    async provideRenameEdits(m, p, newName, t) {
      const r = await ask<WorkspaceEdit>('textDocument/rename', { ...at(m, p), newName }, t)
      try { return r ? toEdits(r) : { edits: [], rejectReason: 'This cannot be renamed' } }
      catch (e: any) { return { edits: [], rejectReason: e.message } }
    },
  })

  const options = (o: monaco.languages.FormattingOptions) => ({ tabSize: o.tabSize, insertSpaces: o.insertSpaces })
  L.registerDocumentFormattingEditProvider(LANG, {
    provideDocumentFormattingEdits: async (m, o, t) =>
      ((await ask<TextEdit[]>('textDocument/formatting', { textDocument: { uri: m.uri.toString() }, options: options(o) }, t)) ?? []).map(edit),
  })
  L.registerDocumentRangeFormattingEditProvider(LANG, {
    provideDocumentRangeFormattingEdits: async (m, r, o, t) =>
      ((await ask<TextEdit[]>('textDocument/rangeFormatting', { textDocument: { uri: m.uri.toString() }, range: rng(r), options: options(o) }, t)) ?? []).map(edit),
  })

  monaco.editor.registerCommand('nm.lsp', (_a, c: Command) => void ask('workspace/executeCommand', { command: c.command, arguments: c.arguments }))
  L.registerCodeActionProvider(LANG, {
    async provideCodeActions(m, r, ctx, t) {
      const diagnostics = ctx.markers.filter(k => k.source === 'ts').map(k => ({ range: rng(k), message: k.message, code: Number(k.code), severity: 1, source: 'typescript' }))
      const list = await ask<any[]>('textDocument/codeAction', { textDocument: { uri: m.uri.toString() }, range: rng(r), context: { diagnostics, only: ctx.only ? [ctx.only] : undefined } }, t)
      const actions = (list ?? []).filter(a => !a.disabled).flatMap((a): monaco.languages.CodeAction[] => {
        const command: Command | undefined = typeof a.command === 'string' ? a : a.command
        let changes: monaco.languages.WorkspaceEdit | undefined
        try { changes = a.edit && toEdits(a.edit) } catch { return [] }
        return [{ title: a.title, kind: a.kind, isPreferred: a.isPreferred, edit: changes, command: command && { id: 'nm.lsp', title: a.title, arguments: [command] } }]
      })
      return { actions, dispose() {} }
    },
  })

  // Colours that depend on what a name means. Unknown until the server is up, then refreshed.
  const refresh = new monaco.Emitter<void>()
  lspState.subscribe(() => { if (lspState.get() === 'ready') refresh.fire() })
  L.registerDocumentSemanticTokensProvider(LANG, {
    onDidChange: refresh.event,
    getLegend: () => conn?.caps.semanticTokensProvider?.legend ?? { tokenTypes: [], tokenModifiers: [] },
    async provideDocumentSemanticTokens(m, _last, t) {
      const r = await ask('textDocument/semanticTokens/full', { textDocument: { uri: m.uri.toString() } }, t)
      return r ? { data: new Uint32Array(r.data), resultId: undefined } : null
    },
    releaseDocumentSemanticTokens() {},
  })
}
