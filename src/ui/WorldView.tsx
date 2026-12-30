import { Menu } from '@base-ui/react/menu'
import { ChevronDown, ChevronRight, MoreHorizontal } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { HOPPER, isPlaced, type Site } from '../core/site.ts'
import { Icon } from './kit.tsx'
import { client, picked, slowFrame } from './session.ts'
import { shallow, useSelect, useStore } from './store.ts'
import { VirtualList } from './VirtualList.tsx'

type Path = (string | number)[]
type Row = { id: string; path: Path; depth: number; value: unknown; open: boolean | null }

const isBranch = (v: unknown): v is object => typeof v === 'object' && v !== null && Object.keys(v).length > 0
const show = (v: unknown) =>
  typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(1))
    : typeof v === 'string' ? `"${v}"`
    : typeof v === 'object' && v ? (Array.isArray(v) ? '[]' : '{}')
    : String(v)
const MAX_MATCHES = 1000

/** The visible rows of the tree. With a query: matching rows and what they are in. */
function flatten(world: Site, open: ReadonlySet<string>, query: string): Row[] {
  const rows: Row[] = []
  const walk = (value: object, path: Path, depth: number): void => {
    for (const k of Object.keys(value)) {
      const v = (value as Record<string, unknown>)[k], p = [...path, Array.isArray(value) ? Number(k) : k], id = p.join('.')
      const branch = isBranch(v)
      if (!query) {
        const isOpen = open.has(id)
        rows.push({ id, path: p, depth, value: v, open: branch ? isOpen : null })
        if (branch && isOpen) walk(v, p, depth + 1)
        continue
      }
      if (rows.length > MAX_MATCHES) return
      const hit = k.toLowerCase().includes(query) || (!branch && show(v).toLowerCase().includes(query))
      const at = rows.length
      rows.push({ id, path: p, depth, value: v, open: branch ? !hit || open.has(id) : null })
      if (branch && hit) {
        if (open.has(id)) walkAll(v, p, depth + 1)
      } else if (branch) walk(v, p, depth + 1)
      if (!hit && rows.length === at + 1) rows.pop()
    }
  }
  const walkAll = (value: object, path: Path, depth: number) => {
    const q = query
    query = ''
    walk(value, path, depth)
    query = q
  }
  walk(world, [], 0)
  return rows
}

export function WorldView() {
  const frame = useStore(slowFrame)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(['pisa']))
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [target, setTarget] = useState<{ id: string; n: number } | null>(null)
  const pick = useStore(picked)
  const world = frame?.world
  const rows = useMemo(() => (world ? flatten(world, open, query.trim().toLowerCase()) : []), [world, open, query])

  useEffect(() => {
    if (!pick) return
    const id = `bricks.${pick.brick}`
    setQuery('')
    setOpen(o => new Set([...o, 'bricks', id]))
    setSelected(id)
    setTarget(t => ({ id, n: (t?.n ?? 0) + 1 }))
  }, [pick])

  if (!world || !frame) return <p className="empty">Run a plan to see its world.</p>
  const editable = frame.status !== 'running'
  const toggle = (r: Row, to = !r.open) => {
    if (r.open === null) return
    setOpen(o => { const n = new Set(o); if (to) n.add(r.id); else n.delete(r.id); return n })
  }
  const index = rows.findIndex(r => r.id === selected)
  return (
    <div className="world">
      <Summary world={world} />
      <div className="pane-tools">
        <input className="filter" type="search" aria-label="Filter world" placeholder="Filter" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      {!rows.length ? <p className="empty">Nothing matches.</p> : (
        <VirtualList
          label="World" role="tree" count={rows.length} rowHeight={20} keyOf={i => rows[i].id}
          selected={index} onSelect={i => setSelected(rows[i].id)}
          onOpen={i => (rows[i].open === null ? editable && setEditing(rows[i].id) : toggle(rows[i]))}
          onKey={(e, i) => {
            if (e.key === 'ArrowRight') toggle(rows[i], true)
            if (e.key === 'ArrowLeft') {
              if (rows[i].open) toggle(rows[i], false)
              else setSelected(rows[i].path.slice(0, -1).join('.') || rows[i].id)
            }
          }}
          show={target && { index: rows.findIndex(r => r.id === target.id), id: String(target.n) }}
          rowProps={i => ({ 'aria-level': rows[i].depth + 1, 'aria-expanded': rows[i].open ?? undefined })}
          row={i => (
            <WorldRow
              row={rows[i]} editable={editable} editing={editing === rows[i].id}
              onToggle={() => toggle(rows[i])} onEdit={on => setEditing(on ? rows[i].id : null)}
            />
          )}
        />
      )}
    </div>
  )
}

type RowProps = { row: Row; editable: boolean; editing: boolean; onToggle: () => void; onEdit: (on: boolean) => void }
const WorldRow = memo(function WorldRow({ row, editable, editing, onToggle, onEdit }: RowProps) {
  const { value, open, path, depth } = row
  const text = open === null ? show(value) : Array.isArray(value) ? `${value.length} items` : `${Object.keys(value as object).length} keys`
  const cell = useRef<HTMLSpanElement>(null), before = useRef(text)
  useEffect(() => {
    if (before.current !== text) cell.current?.animate([{ backgroundColor: '#3f5bd6' }, { backgroundColor: 'transparent' }], { duration: 700, easing: 'ease-out' })
    before.current = text
  }, [text])

  const commit = (raw: string) => {
    onEdit(false)
    let v: unknown = raw
    if (typeof value === 'number') { if (raw.trim() === '' || !Number.isFinite(v = Number(raw))) return }
    else if (typeof value !== 'string') try { v = JSON.parse(raw) } catch { /* keep as text */ }
    if (v !== value) client.send({ type: 'edit-world', path, value: v })
  }
  const isBrick = path.length === 2 && path[0] === 'bricks'
  return (
    <div className="tree-row" style={{ paddingLeft: 6 + depth * 14 }}>
      <span className="twisty" onClick={open === null ? undefined : onToggle}>
        {open !== null && <Icon of={open ? ChevronDown : ChevronRight} />}
      </span>
      <span className="tree-key">{path[path.length - 1]}</span>
      {editing && open === null ? (
        <input
          className="tree-edit" autoFocus aria-label={path.join('.')} defaultValue={typeof value === 'string' ? value : JSON.stringify(value)}
          onFocus={e => e.target.select()} onBlur={e => commit(e.target.value)} onClick={e => e.stopPropagation()}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { e.currentTarget.value = typeof value === 'string' ? value : JSON.stringify(value); e.currentTarget.blur() }
          }}
        />
      ) : open === null && editable ? (
        <button
          type="button" tabIndex={-1} className={`tree-value can-edit ${typeof value}`}
          onClick={() => (typeof value === 'boolean' ? client.send({ type: 'edit-world', path, value: !value }) : onEdit(true))}
        ><span ref={cell}>{text}</span></button>
      ) : (
        <span className={`tree-value ${open === null ? typeof value : 'count'}`}><span ref={cell}>{text}</span></span>
      )}
      {isBrick && <BrickMenu id={String(path[1])} />}
    </div>
  )
}, (a, b) => a.editable === b.editable && a.editing === b.editing && a.row.open === b.row.open && a.row.depth === b.row.depth && a.row.id === b.row.id
  && (a.row.value === b.row.value || (a.row.open !== null && b.row.open !== null && Object.keys(a.row.value as object).length === Object.keys(b.row.value as object).length)))

function BrickMenu({ id }: { id: string }) {
  const knock = (x: number, y: number, z: number) => client.send({ type: 'knock', brick: id, impulse: { x, y, z } })
  return (
    <Menu.Root>
      <Menu.Trigger className="row-menu" aria-label={`Actions for ${id}`} onClick={e => e.stopPropagation()}><Icon of={MoreHorizontal} /></Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="layer" align="end" sideOffset={2}>
          <Menu.Popup className="popup" onClick={e => e.stopPropagation()}>
            <Menu.Item className="item" onClick={() => knock(0, 700, 150)}>Knock away from the robot</Menu.Item>
            <Menu.Item className="item" onClick={() => knock(500, 0, 100)}>Knock sideways</Menu.Item>
            <Menu.Item className="item" onClick={() => client.send({ type: 'remove-brick', brick: id })}>Remove brick</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

const JOINTS = ['lift', 'swing', 'elbow', 'wrist'] as const

function Summary({ world }: { world: Site }) {
  const { slots } = world.wall
  const built = useMemo(() => slots.map(s => isPlaced(world, s)), [world])
  const placed = built.filter(Boolean).length, next = slots[built.indexOf(false)]
  const joints = useSelect(slowFrame, f => f?.world.pisa ?? world.pisa, shallow)
  return (
    <div className="summary">
      <dl>
        <div><dt>Bricks placed</dt><dd>{placed} / {slots.length}</dd></div>
        <div><dt>Next slot</dt><dd>{next?.id ?? 'none'}</dd></div>
        <div><dt>Hopper</dt><dd>{world.pisa.lns.mortar.toFixed(1)} / {HOPPER.capacity} l</dd></div>
      </dl>
      <table>
        <thead><tr><th scope="col">Pisa</th>{JOINTS.map(j => <th key={j} scope="col">{j}</th>)}</tr></thead>
        <tbody>
          {(['pnp', 'lns'] as const).map(a => (
            <tr key={a}><th scope="row">{a}</th>{JOINTS.map(j => <td key={j}>{joints[a].joints[j].pos.toFixed(1)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
