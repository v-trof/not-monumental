import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-400-italic.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { startLsp } from './lsp.ts'
import { monaco } from './monaco.ts'
import { startSession } from './session.ts'
import { workspace } from './workspace.ts'

createRoot(document.getElementById('root')!).render(<App />)
startSession()
void document.fonts.ready.then(() => monaco.editor.remeasureFonts())

// The language server needs to know where the workspace is.
const off = workspace.view.subscribe(() => {
  if (!workspace.view.get().ready) return
  off()
  startLsp()
})
