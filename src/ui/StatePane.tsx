import { Tabs } from '@base-ui/react/tabs'
import { Columns2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { Toggle } from '@base-ui/react/toggle'
import { Icon, Tip } from './kit.tsx'
import { PlanView } from './PlanView.tsx'
import { picked } from './session.ts'
import { persisted, useStore } from './store.ts'
import { WorldView } from './WorldView.tsx'

const both = persisted('nm.state.both', true)
const tab = persisted<'world' | 'plan'>('nm.state.tab', 'plan')

export function StatePane() {
  const box = useRef<HTMLElement>(null)
  const [wide, setWide] = useState(false)
  const split = useStore(both), current = useStore(tab)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width >= 680))
    ro.observe(box.current!)
    const off = picked.subscribe(() => tab.set('world'))
    return () => { ro.disconnect(); off() }
  }, [])
  const button = wide && (
    <Tip text="Show side by side">
      <Toggle className="icon-button push" aria-label="Show side by side" pressed={split} onPressedChange={v => both.set(v)}><Icon of={Columns2} /></Toggle>
    </Tip>
  )
  return (
    <section className="pane" aria-label="State" ref={box}>
      {wide && split ? (
        <Group orientation="horizontal" className="fill">
          <Panel minSize="25%" className="column"><div className="pane-head"><h2>World</h2></div><WorldView /></Panel>
          <Separator className="sep-v" aria-label="Resize world and plan" />
          <Panel minSize="25%" className="column"><div className="pane-head"><h2>Plan</h2>{button}</div><PlanView /></Panel>
        </Group>
      ) : (
        <Tabs.Root className="fill column" value={current} onValueChange={v => tab.set(v)}>
          <div className="pane-head">
            <Tabs.List className="tabs" aria-label="State" activateOnFocus>
              <Tabs.Tab value="world">World</Tabs.Tab>
              <Tabs.Tab value="plan">Plan</Tabs.Tab>
            </Tabs.List>
            {button}
          </div>
          <Tabs.Panel value="world" className="fill column" tabIndex={-1}><WorldView /></Tabs.Panel>
          <Tabs.Panel value="plan" className="fill column" tabIndex={-1}><PlanView /></Tabs.Panel>
        </Tabs.Root>
      )}
    </section>
  )
}
