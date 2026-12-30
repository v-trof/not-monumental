import { useEffect, useRef, useState } from 'react'
import type { EngineClient } from '../engine/client.ts'
import { Stage } from './stage.ts'
import './scene.css'

/** Speed given to a knocked brick, mm/s. */
const KNOCK = 600

export type SiteViewProps = {
  client: Pick<EngineClient, 'frame' | 'send'>
  onPickBrick?: (id: string | null) => void
}

/** The 3D view of the site. Fills its parent. */
export function SiteView({ client, onPickBrick }: SiteViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLDivElement>(null)
  const stage = useRef<Stage | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [follow, setFollow] = useState(false)
  const [ghosts, setGhosts] = useState(true)
  const live = useRef({ selected, onPickBrick })
  live.current = { selected, onPickBrick }

  const select = (id: string | null) => {
    if (id === live.current.selected) return
    setSelected(id)
    live.current.onPickBrick?.(id)
  }

  useEffect(() => {
    const s = stage.current = new Stage(host.current!)
    s.onPick = select
    // Move the chip with its brick, without going through React.
    s.onRender = () => {
      const id = live.current.selected, el = chip.current
      if (!id || !el) return
      const at = s.brickOnScreen(id)
      el.style.visibility = at ? 'visible' : 'hidden'
      if (at) el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y - 14)}px) translate(-50%, -100%)`
    }
    const sync = () => {
      s.setFrame(client.frame.get())
      const id = live.current.selected
      if (id && !s.hasBrick(id)) select(null)
    }
    sync()
    const stop = client.frame.subscribe(sync)
    return () => {
      stop()
      s.dispose()
      stage.current = null
    }
  }, [client])

  useEffect(() => stage.current?.select(selected), [client, selected])
  useEffect(() => stage.current?.setGhosts(ghosts), [client, ghosts])
  useEffect(() => stage.current?.setFollow(follow), [client, follow])

  const knock = () => {
    const d = stage.current?.awayFromCamera()
    if (selected && d) client.send({ type: 'knock', brick: selected, impulse: { x: d.x * KNOCK, y: d.y * KNOCK, z: 0 } })
  }
  const jump = (v: 'fit' | 'front' | 'top') => {
    setFollow(false)
    stage.current?.view(v)
  }

  return (
    <div ref={host} className="nm-scene">
      <div className="nm-scene-bar" role="toolbar" aria-label="3D view">
        <button type="button" onClick={() => jump('fit')}>Fit</button>
        <button type="button" onClick={() => jump('front')}>Front</button>
        <button type="button" onClick={() => jump('top')}>Top</button>
        <span className="nm-scene-sep" />
        <button type="button" aria-pressed={follow} onClick={() => setFollow(v => !v)}>Follow robot</button>
        <button type="button" aria-pressed={ghosts} onClick={() => setGhosts(v => !v)}>Design</button>
      </div>
      {selected && (
        <div ref={chip} className="nm-scene-chip" style={{ visibility: 'hidden' }}>
          <span>{selected}</span>
          <button type="button" onClick={knock}>Knock</button>
          <button type="button" onClick={() => client.send({ type: 'remove-brick', brick: selected })}>Remove</button>
        </div>
      )}
    </div>
  )
}
