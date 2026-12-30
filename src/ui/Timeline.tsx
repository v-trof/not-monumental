import { Button } from '@base-ui/react/button'
import { NumberField } from '@base-ui/react/number-field'
import { Popover } from '@base-ui/react/popover'
import { Slider } from '@base-ui/react/slider'
import { Tooltip } from '@base-ui/react/tooltip'
import { ChevronFirst, ChevronLast, FastForward, Pause, SlidersHorizontal } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isPlaced } from '../core/site.ts'
import type { Limits, TimelineMark } from '../engine/protocol.ts'
import { Icon, IconButton, Tip, clock, duration } from './kit.tsx'
import { TICKS_PER_SECOND, client, entry, limits, simulateAll, slowFrame } from './session.ts'
import { shallow, useSelect, useStore } from './store.ts'

const COLORS = { run: '#ffffff', brick: '#7f93e8', fail: '#ff7fa8', done: '#6fe0b0' }

/** Sends at most one seek per animation frame, always the latest. */
let wanted: number | null = null
export function seek(tick: number) {
  if (wanted === null) requestAnimationFrame(() => {
    client.send({ type: 'seek', tick: wanted! })
    wanted = null
  })
  wanted = tick
}

export function Timeline() {
  const f = useSelect(client.frame, f => (f && f.lastTick > f.firstTick ? { tick: f.tick, first: f.firstTick, last: f.lastTick } : null), shallow)
  const marks = useStore(client.marks)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(0)
  // While dragging, the thumb follows the pointer rather than the frames that trail it.
  const [drag, setDrag] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const first = f?.first ?? 0, last = f?.last ?? 0, span = Math.max(1, last - first)
  const tick = drag ?? f?.tick ?? 0
  const past = !!f && f.tick < last
  const simulating = useSelect(client.frame, f => !!f?.simulating)

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(canvas.current!)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    const c = canvas.current!, g = c.getContext('2d')!, dpr = devicePixelRatio, h = 26
    c.width = width * dpr
    c.height = h * dpr
    g.scale(dpr, dpr)
    const x = (t: number) => ((t - first) / span) * width
    for (const kind of ['brick', 'run', 'done', 'fail'] as const) {
      g.fillStyle = COLORS[kind]
      for (const m of marks) if (m.kind === kind && m.tick >= first) g.fillRect(Math.round(Math.min(x(m.tick), width - 2)), kind === 'brick' ? 15 : 3, kind === 'brick' ? 1 : 2, kind === 'brick' ? 8 : 20)
    }
  }, [marks, first, span, width])

  const near = (t: number): TimelineMark | undefined => {
    const reach = (span / Math.max(1, width)) * 5
    let best: TimelineMark | undefined
    for (const m of marks) if (Math.abs(m.tick - t) <= reach && (!best || Math.abs(m.tick - t) <= Math.abs(best.tick - t))) best = m
    return best
  }
  const hovered = hover === null ? undefined : near(hover)

  return (
    <footer className={`timeline ${past ? 'past' : ''}`} aria-label="Timeline">
      <IconButton icon={ChevronFirst} label="Go to start" disabled={!f} onClick={() => seek(first)} />
      <Tooltip.Root trackCursorAxis="x" disabled={!f}>
        <Tooltip.Trigger
          delay={0} render={<div className="track-box" />}
          onPointerMove={e => {
            const r = canvas.current!.getBoundingClientRect()
            setHover(Math.round(first + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * span))
          }}
        >
          <canvas ref={canvas} aria-hidden />
          <Slider.Root
            value={f ? tick : 0} min={first} max={first + span} step={1} largeStep={TICKS_PER_SECOND} disabled={!f}
            onValueChange={v => { setDrag(v as number); seek(v as number) }} onValueCommitted={() => setDrag(null)}
          >
            <Slider.Control className="track-control">
              <Slider.Track className="track">
                <Slider.Indicator className="track-fill" />
                <Slider.Thumb className="track-thumb" aria-label="Time" getAriaValueText={(_, v) => clock((v - first) / TICKS_PER_SECOND)} />
              </Slider.Track>
            </Slider.Control>
          </Slider.Root>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Positioner side="top" sideOffset={2} className="layer">
            <Tooltip.Popup className="tip mono">
              {hover !== null && clock(hover / TICKS_PER_SECOND)}{hovered && <span className="tip-note">{hovered.label}</span>}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      <IconButton icon={ChevronLast} label="Go to latest" disabled={!past} onClick={() => seek(last)} />
      <div className="timeline-info">
        {past ? (
          <>
            <span><b>In the past.</b> Resuming discards the later {duration((last - tick) / TICKS_PER_SECOND)}.</span>
            <Button className="button" onClick={() => client.send({ type: 'resume' })}>Resume from here</Button>
          </>
        ) : simulating ? <Progress /> : <span className="mono">{f ? `${clock(tick / TICKS_PER_SECOND)}  tick ${tick}` : 'No history yet'}</span>}
      </div>
      <SimulateAll simulating={simulating} />
    </footer>
  )
}

/** How far a simulation has come. */
function Progress() {
  const text = useSelect(slowFrame, f => {
    if (!f) return ''
    const { slots } = f.world.wall
    return `${slots.reduce((n, s) => n + (isPlaced(f.world, s) ? 1 : 0), 0)} / ${slots.length} bricks  ${clock(f.tick / TICKS_PER_SECOND)}`
  })
  return <span className="mono">{text}</span>
}

function SimulateAll({ simulating }: { simulating: boolean }) {
  const e = useStore(entry), l = useStore(limits)
  const field = (key: keyof Limits, label: string) => (
    <NumberField.Root className="limit" value={l[key]} min={0.05} max={1000} step={key === 'hours' ? 1 : 0.1} onValueChange={v => v && limits.set({ ...limits.get(), [key]: v })}>
      <label>{label}<span><NumberField.Input /> h</span></label>
    </NumberField.Root>
  )
  return (
    <div className="simulate">
      {simulating
        ? <Button className="button" onClick={() => client.send({ type: 'pause' })}><Icon of={Pause} />Pause</Button>
        : (
          <Tip side="top" text="Run to the end of the plan as fast as possible">
            <Button className="button" disabled={!e} focusableWhenDisabled onClick={simulateAll}><Icon of={FastForward} />Simulate all</Button>
          </Tip>
        )}
      <Popover.Root>
        <Popover.Trigger className="icon-button" aria-label="Simulation limits"><Icon of={SlidersHorizontal} /></Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="end" sideOffset={8} className="layer">
            <Popover.Popup className="popup limits">
              <Popover.Title>Stop simulating after</Popover.Title>
              {field('hours', 'In total')}
              {field('idleHours', 'No brick placed for')}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
