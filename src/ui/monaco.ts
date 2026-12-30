/** Monaco with TypeScript highlighting only: language features come from the language server (lsp.ts). */
import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/features/register.all.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

const c = {
  panel: '#090e26', raised: '#141c48', border: '#24306b', text: '#dfe5ff', dim: '#5f6ba6',
  blue: '#5b7cff', select: '#24368f',
}
monaco.editor.defineTheme('site', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: c.text.slice(1) },
    { token: 'comment', foreground: '7683bd', fontStyle: 'italic' },
    { token: 'keyword', foreground: '8fa6ff' },
    { token: 'string', foreground: '9be3b4' },
    { token: 'number', foreground: 'ffc06b' },
    { token: 'regexp', foreground: 'ffc06b' },
    { token: 'delimiter', foreground: 'a9b4e6' },
    { token: 'type', foreground: '7fdcf0' },
    { token: 'class', foreground: '7fdcf0' },
    { token: 'interface', foreground: '7fdcf0' },
    { token: 'enum', foreground: '7fdcf0' },
    { token: 'typeParameter', foreground: '7fdcf0' },
    { token: 'namespace', foreground: '7fdcf0' },
    { token: 'function', foreground: 'ffffff' },
    { token: 'member', foreground: 'ffffff' },
    { token: 'method', foreground: 'ffffff' },
    { token: 'property', foreground: 'c3cdfb' },
    { token: 'parameter', foreground: 'e8c9ff' },
    { token: 'enumMember', foreground: 'ffc06b' },
  ],
  colors: {
    'editor.background': c.panel,
    'editor.foreground': c.text,
    'editorLineNumber.foreground': c.dim,
    'editorLineNumber.activeForeground': c.text,
    'editor.lineHighlightBackground': '#101740',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': c.select,
    'editor.inactiveSelectionBackground': '#1b2866',
    'editor.wordHighlightBackground': '#26377f80',
    'editor.findMatchBackground': '#7a5b1b',
    'editor.findMatchHighlightBackground': '#7a5b1b80',
    'editorCursor.foreground': '#ffffff',
    'editorIndentGuide.background1': '#1a2354',
    'editorIndentGuide.activeBackground1': '#3a4a9c',
    'editorBracketMatch.background': '#26377f',
    'editorBracketMatch.border': '#00000000',
    'editorBracketHighlight.foreground1': '#a9b4e6',
    'editorBracketHighlight.foreground2': '#a9b4e6',
    'editorBracketHighlight.foreground3': '#a9b4e6',
    'editorWidget.background': c.raised,
    'editorWidget.border': c.border,
    'editorSuggestWidget.selectedBackground': '#2b3f9e',
    'editorSuggestWidget.highlightForeground': '#9db2ff',
    'editorHoverWidget.background': c.raised,
    'editorHoverWidget.border': c.border,
    'editorGutter.background': c.panel,
    'editorError.foreground': '#ff6f9c',
    'editorWarning.foreground': '#f2c14e',
    'editorStickyScroll.background': c.panel,
    'editorStickyScrollHover.background': c.raised,
    'input.background': c.panel,
    'input.border': c.border,
    'focusBorder': c.blue,
    'list.hoverBackground': '#1c2759',
    'list.activeSelectionBackground': '#2b3f9e',
    'list.focusBackground': '#2b3f9e',
    'menu.background': c.raised,
    'menu.selectionBackground': '#2b3f9e',
    'peekViewEditor.background': '#0c1233',
    'peekViewResult.background': c.raised,
    'peekViewTitle.background': c.raised,
    'peekView.border': c.blue,
    'scrollbar.shadow': '#00000000',
    'scrollbarSlider.background': '#33429066',
    'scrollbarSlider.hoverBackground': '#4456b399',
  },
})
monaco.editor.setTheme('site')

export { monaco }
export type Model = monaco.editor.ITextModel
