import { Tooltip } from '@base-ui/react/tooltip'
import { useEffect } from 'react'
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels'
import { CommandLog } from './CommandLog.tsx'
import { EditorPane } from './EditorPane.tsx'
import { Preview } from './Preview.tsx'
import { StatePane } from './StatePane.tsx'
import { Timeline } from './Timeline.tsx'
import { Toolbar } from './Toolbar.tsx'
import { run, step } from './session.ts'
import { workspace } from './workspace.ts'

function onKeyDown(e: KeyboardEvent) {
  const ctrl = e.ctrlKey || e.metaKey
  if (document.querySelector('[role=dialog], [role=alertdialog]')) return
  if (ctrl && e.key === 'Enter') run()
  else if (ctrl && !e.shiftKey && e.key.toLowerCase() === 's') void workspace.saveAll()
  else if (e.key === 'F10') step(e.shiftKey ? -1 : 1)
  else return
  e.preventDefault()
  e.stopPropagation()
}

export function App() {
  const main = useDefaultLayout({ id: 'nm.main' }), left = useDefaultLayout({ id: 'nm.left' }), right = useDefaultLayout({ id: 'nm.right' })
  useEffect(() => {
    // Capture, so that the editor does not take these first.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
  return (
    <Tooltip.Provider delay={400} closeDelay={0}>
      <div className="app">
        <Toolbar />
        <Group orientation="horizontal" className="fill" {...main}>
          <Panel id="left" minSize={360} defaultSize="54%">
            <Group orientation="vertical" className="fill" {...left}>
              <Panel id="editor" minSize={160} defaultSize="58%"><EditorPane /></Panel>
              <Separator className="sep-h" aria-label="Resize editor and state" />
              <Panel id="state" minSize={120}><StatePane /></Panel>
            </Group>
          </Panel>
          <Separator className="sep-v" aria-label="Resize left and right" />
          <Panel id="right" minSize={320}>
            <Group orientation="vertical" className="fill" {...right}>
              <Panel id="preview" minSize={160} defaultSize="66%"><Preview /></Panel>
              <Separator className="sep-h" aria-label="Resize preview and commands" />
              <Panel id="log" minSize={100}><CommandLog /></Panel>
            </Group>
          </Panel>
        </Group>
        <Timeline />
      </div>
    </Tooltip.Provider>
  )
}
