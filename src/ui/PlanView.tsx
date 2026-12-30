import { Toggle } from '@base-ui/react/toggle'
import { Ban, Braces, Check, ChevronDown, ChevronRight, Circle, LocateFixed, Play, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { NodeStatus, PlanNodeView } from '../engine/protocol.ts'
import { Icon, Tip, duration } from './kit.tsx'
import { client, follow, following } from './session.ts'
import { useSelect, useStore } from './store.ts'
import { VirtualList } from './VirtualList.tsx'
import { workspace } from './workspace.ts'

const ICON = { pending: Circle, running: Play, done: Check, failed: X, cancelled: Ban }
type Row = { n: PlanNodeView; depth: number; open: boolean | null }

const onPath = (s: NodeStatus) => s === 'running' || s === 'failed'

function flatten(tree: PlanNodeView | null, chosen: ReadonlyMap<string, boolean>): Row[] {
  const rows: Row[] = []
  const walk = (n: PlanNodeView, depth: number) => {
    const open = n.childCount ? chosen.get(n.id) ?? (onPath(n.status) && !!n.children) : null
    rows.push({ n, depth, open })
    if (open) for (const c of n.children ?? []) walk(c, depth + 1)
  }
  if (tree) walk(tree, 0)
  return rows
}

export function PlanView() {
  const { tree } = useStore(client.trace)
  const runId = useSelect(client.frame, f => f?.runId ?? 0)
  // What the user opened or closed by hand; the rest follows the running path.
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [selected, setSelected] = useState<string | null>(null)
  const isFollowing = useStore(following)
  const [json, setJson] = useState(false)
  const rows = useMemo(() => flatten(tree, chosen), [tree, chosen])
  useEffect(() => { setChosen(new Map()); setSelected(null) }, [runId])

  const wanted = useMemo(() => [...chosen].filter(([, open]) => open).map(([id]) => id), [chosen])
  useEffect(() => client.send({ type: 'expand', ids: wanted }), [wanted.join()])

  const running = useMemo(() => {
    let at = -1
    rows.forEach((r, i) => { if (r.n.status === 'running' && (at < 0 || r.depth > rows[at].depth)) at = i })
    return at
  }, [rows])
  const index = rows.findIndex(r => r.n.id === selected)
  const toggle = (r: Row, to = !r.open) => r.open !== null && setChosen(c => new Map(c).set(r.n.id, to))

  return (
    <div className="plan">
      <div className="pane-tools">
        <Toggle className="button" pressed={isFollowing} onPressedChange={v => { follow.set(v); following.set(v) }}><Icon of={LocateFixed} />Follow running step</Toggle>
        <Toggle className="button" pressed={json} onPressedChange={setJson}><Icon of={Braces} />JSON</Toggle>
      </div>
      {!tree ? <p className="empty">Run a plan to see its steps.</p> : (
        <VirtualList
          label="Plan" role="tree" count={rows.length} rowHeight={22} keyOf={i => rows[i].n.id} selected={index}
          onSelect={i => { const { n } = rows[i]; setSelected(n.id); following.set(false); if (n.loc) workspace.openLoc(n.loc) }}
          onOpen={i => toggle(rows[i])}
          onKey={(e, i) => {
            if (e.key === 'ArrowRight') toggle(rows[i], true)
            if (e.key === 'ArrowLeft') {
              if (rows[i].open) toggle(rows[i], false)
              else setSelected(rows[i].n.id.replace(/\.?\d+$/, '') || rows[i].n.id)
            }
          }}
          show={isFollowing && running >= 0 ? { index: running, id: rows[running].n.id } : null}
          onUserScroll={() => following.set(false)}
          rowProps={i => ({ 'aria-level': rows[i].depth + 1, 'aria-expanded': rows[i].open ?? undefined })}
          row={i => <PlanRow row={rows[i]} onToggle={() => toggle(rows[i])} />}
        />
      )}
      {json && tree && <Json node={index >= 0 ? rows[index].n : running >= 0 ? rows[running].n : tree} />}
    </div>
  )
}

function PlanRow({ row: { n, depth, open }, onToggle }: { row: Row; onToggle: () => void }) {
  return (
    <div className={`tree-row plan-row ${n.status}`} style={{ paddingLeft: 4 + depth * 9 }}>
      <span className="twisty" onClick={e => { if (open !== null) { e.stopPropagation(); onToggle() } }}>
        {open !== null && <Icon of={open ? ChevronDown : ChevronRight} />}
      </span>
      <span className="node-status" role="img" aria-label={n.status}><Icon of={ICON[n.status]} /></span>
      <span className="node-tag">{n.tag}</span>
      <span className="node-label ellipsis">{n.label !== n.tag && n.label}</span>
      {n.machine && <span className={`chip ${n.machine}`}>{n.machine}</span>}
      {n.error && <Tip text={n.error}><span className="node-error ellipsis">{n.error}</span></Tip>}
      <span className="node-duration">{n.startedAt !== undefined && (n.endedAt !== undefined ? duration(Math.max(0, n.endedAt - n.startedAt)) : n.status === 'running' && <Since start={n.startedAt} />)}</span>
    </div>
  )
}

function Since({ start }: { start: number }) {
  return useSelect(client.frame, f => duration(Math.max(0, Math.floor(((f?.world.time ?? start) - start) * 10) / 10)))
}

function Json({ node }: { node: PlanNodeView }) {
  const text = useMemo(() => JSON.stringify(node, null, 2), [node])
  return <pre className="json" tabIndex={0} aria-label="Step as JSON">{text.length > 20000 ? text.slice(0, 20000) + '\n(cut off)' : text}</pre>
}
