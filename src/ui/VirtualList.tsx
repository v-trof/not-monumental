import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

type Props = {
  label: string
  role: 'tree' | 'listbox'
  count: number
  rowHeight: number
  keyOf: (i: number) => string
  row: (i: number) => ReactNode
  /** ARIA for a row, such as its level in a tree. */
  rowProps?: (i: number) => Record<string, unknown>
  selected: number
  onSelect: (i: number) => void
  /** Enter or a double click. */
  onOpen?: (i: number) => void
  onKey?: (e: KeyboardEvent, i: number) => void
  /** Keep the end in view as rows are added, until the user scrolls away. */
  stick?: boolean
  /** Bring this row into view whenever the value changes. */
  show?: { index: number; id: string } | null
  onUserScroll?: () => void
}

/** A list that only renders the rows in view. The list has the focus; arrows move the selection. */
export function VirtualList(p: Props) {
  const box = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const [view, setView] = useState({ top: 0, height: 400 })
  const id = (i: number) => `${p.label.replace(/\W/g, '')}-${i}`

  const measure = () => {
    const el = box.current!
    atEnd.current = el.scrollTop + el.clientHeight >= el.scrollHeight - p.rowHeight
    setView(v => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }))
  }
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      if (p.stick && atEnd.current) box.current!.scrollTop = 1e9
      measure()
    })
    ro.observe(box.current!)
    return () => ro.disconnect()
  }, [p.stick])
  useLayoutEffect(() => {
    if (p.stick && atEnd.current) box.current!.scrollTop = 1e9
    measure()
  }, [p.count, p.stick])

  const reveal = (i: number, centre = false) => {
    const el = box.current!, y = i * p.rowHeight
    if (y >= el.scrollTop && y + p.rowHeight <= el.scrollTop + el.clientHeight) return
    el.scrollTop = centre ? y - el.clientHeight / 2 : y < el.scrollTop ? y : y + p.rowHeight - el.clientHeight
  }
  useEffect(() => {
    if (p.show && p.show.index >= 0) reveal(p.show.index, true)
  }, [p.show?.id, p.show && p.show.index >= 0])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== box.current) return
    const page = Math.max(1, Math.floor(view.height / p.rowHeight) - 1)
    const to = { ArrowDown: p.selected + 1, ArrowUp: p.selected - 1, PageDown: p.selected + page, PageUp: p.selected - page, Home: 0, End: p.count - 1 }[e.key]
    if (to !== undefined && p.count) {
      e.preventDefault()
      const i = Math.max(0, Math.min(p.count - 1, to))
      p.onSelect(i)
      reveal(i)
    } else if (p.selected >= 0 && e.key === 'Enter') p.onOpen?.(p.selected)
    else if (p.selected >= 0) p.onKey?.(e, p.selected)
  }

  const from = Math.max(0, Math.floor(view.top / p.rowHeight) - 4)
  const to = Math.min(p.count, Math.ceil((view.top + view.height) / p.rowHeight) + 4)
  return (
    <div
      ref={box} className="vlist" tabIndex={0} role={p.role} aria-label={p.label}
      aria-activedescendant={p.selected >= from && p.selected < to ? id(p.selected) : undefined}
      onScroll={measure} onWheel={p.onUserScroll} onKeyDown={onKeyDown}
    >
      <div style={{ height: p.count * p.rowHeight, position: 'relative' }} role="presentation">
        {Array.from({ length: Math.max(0, to - from) }, (_, k) => {
          const i = from + k
          return (
            <div
              key={p.keyOf(i)} id={id(i)} role={p.role === 'tree' ? 'treeitem' : 'option'} aria-selected={i === p.selected} {...p.rowProps?.(i)}
              aria-setsize={p.role === 'listbox' ? p.count : undefined} aria-posinset={p.role === 'listbox' ? i + 1 : undefined}
              className="vrow" style={{ height: p.rowHeight, transform: `translateY(${i * p.rowHeight}px)` }}
              onClick={() => p.onSelect(i)} onDoubleClick={() => p.onOpen?.(i)}
            >
              {p.row(i)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
