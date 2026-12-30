import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { useMemo, useState } from 'react'
import type { LogEntry } from '../engine/protocol.ts'
import { Tip, clock, duration } from './kit.tsx'
import { client } from './session.ts'
import { useSelect, useStore } from './store.ts'
import { seek } from './Timeline.tsx'
import { VirtualList } from './VirtualList.tsx'
import { workspace } from './workspace.ts'

const MACHINES = ['wagon', 'pnp', 'lns', 'petra', 'panama', 'plan'] as const
const WORD = { running: '...', ok: 'ok', failed: 'failed', cancelled: 'cancelled' }
type Row = { e: LogEntry; reason: boolean }

export function CommandLog() {
  const { log } = useStore(client.trace)
  const [machines, setMachines] = useState<string[]>([])
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  /** Commands from this tick on have not happened yet at the time shown. */
  const until = useSelect(client.frame, f => (f && f.tick < f.lastTick ? log.find(e => e.tick >= f.tick)?.tick ?? Infinity : Infinity))

  const rows = useMemo(() => {
    const q = text.trim().toLowerCase(), out: Row[] = []
    for (const e of log) {
      if (machines.length && !machines.includes(e.machine)) continue
      if (q && !e.text.toLowerCase().includes(q) && !e.error?.toLowerCase().includes(q)) continue
      out.push({ e, reason: false })
      if (e.error) out.push({ e, reason: true })
    }
    return out
  }, [log, machines, text])
  const keyOf = (r: Row) => r.e.id + (r.reason ? '!' : '')
  const present = useMemo(() => new Set(log.map(e => e.machine)), [log])
  const selected = useMemo(() => rows.findIndex(r => keyOf(r) === picked), [rows, picked])

  const select = (i: number) => {
    const { e } = rows[i]
    setPicked(keyOf(rows[i]))
    seek(e.tick)
    if (e.loc) workspace.openLoc(e.loc)
  }
  return (
    <section className="pane" aria-label="Command log">
      <div className="pane-head">
        <h2>Commands</h2>
        <ToggleGroup multiple className="chips" aria-label="Machines" value={machines} onValueChange={setMachines}>
          {MACHINES.filter(m => present.has(m) || machines.includes(m)).map(m => <Toggle key={m} value={m} className={`chip ${m}`}>{m}</Toggle>)}
        </ToggleGroup>
        <input className="filter" type="search" aria-label="Filter commands" placeholder="Filter" value={text} onChange={e => setText(e.target.value)} />
      </div>
      {!log.length ? <p className="empty">Run a plan to see its commands.</p>
        : !rows.length ? <p className="empty">No commands match.</p>
        : (
          <VirtualList
            label="Commands" role="listbox" stick count={rows.length} rowHeight={22} selected={selected} onSelect={select}
            keyOf={i => keyOf(rows[i])}
            row={i => {
              const { e, reason } = rows[i]
              const dim = e.tick >= until ? 'later' : ''
              if (reason) return <div className={`log-row reason ${dim}`}><Tip text={e.error!}><span className="ellipsis">{e.error}</span></Tip></div>
              return (
                <div className={`log-row ${e.status} ${dim}`}>
                  <span className="log-time">{clock(e.time)}</span>
                  <span className={`chip ${e.machine}`}>{e.machine}</span>
                  <span className="ellipsis log-text">{e.text}</span>
                  <span className="log-duration">{e.endedAt !== undefined && duration(e.endedAt - e.time)}</span>
                  <span className="log-status">{WORD[e.status]}</span>
                </div>
              )
            }}
          />
        )}
    </section>
  )
}
