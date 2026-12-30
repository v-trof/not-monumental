import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { Field } from '@base-ui/react/field'
import { Menu } from '@base-ui/react/menu'
import { FilePlus, MoreHorizontal } from 'lucide-react'
import { useState } from 'react'
import { Icon, IconButton, Tip } from './kit.tsx'
import { useStore } from './store.ts'
import { workspace } from './workspace.ts'

type Ask = { kind: 'create' } | { kind: 'rename' | 'delete'; path: string }

export function FileList() {
  const { files } = useStore(workspace.view)
  const active = workspace.path(useStore(workspace.active))
  const [ask, setAsk] = useState<Ask | null>(null)
  const [last, setLast] = useState<Ask>({ kind: 'create' })
  const open = (a: Ask) => { setLast(a); setAsk(a) }
  return (
    <nav className="files" aria-label="Plan files">
      <div className="files-head"><h2>Files</h2><IconButton icon={FilePlus} label="New file" onClick={() => open({ kind: 'create' })} /></div>
      <ul>
        {files.map(f => (
          <li key={f.path} className={f.path === active ? 'current' : undefined}>
            <Tip text={f.path} side="right">
            <button type="button" className="file ellipsis" aria-current={f.path === active || undefined} onClick={() => void workspace.open(workspace.uri(f.path))}>
              {f.path.includes('/') && <span className="folder">{f.path.slice(0, f.path.lastIndexOf('/') + 1)}</span>}{f.path.slice(f.path.lastIndexOf('/') + 1)}
            </button>
            </Tip>
            <Menu.Root>
              <Menu.Trigger className="row-menu" aria-label={`Actions for ${f.path}`}><Icon of={MoreHorizontal} /></Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner className="layer" align="end" sideOffset={2}>
                  <Menu.Popup className="popup">
                    <Menu.Item className="item" onClick={() => open({ kind: 'rename', path: f.path })}>Rename</Menu.Item>
                    <Menu.Item className="item" onClick={() => open({ kind: 'delete', path: f.path })}>Delete</Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          </li>
        ))}
      </ul>
      {last.kind === 'delete'
        ? <DeleteDialog key={last.path} path={last.path} open={!!ask} onClose={() => setAsk(null)} />
        : <NameDialog key={last.kind + ('path' in last ? last.path : '')} from={last.kind === 'rename' ? last.path : null} open={!!ask} onClose={() => setAsk(null)} />}
    </nav>
  )
}

function NameDialog({ from, open, onClose }: { from: string | null; open: boolean; onClose: () => void }) {
  const [name, setName] = useState(from ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    const path = name.trim().replace(/\\/g, '/').replace(/(\.ts)?$/, '.ts')
    if (path === '.ts') return setError('Enter a name')
    setBusy(true)
    try {
      await (from ? workspace.rename(from, path) : workspace.create(path))
      setName(from ?? '')
      setError('')
      onClose()
    } catch (e: any) { setError(e.message) }
    setBusy(false)
  }
  return (
    <Dialog.Root open={open} onOpenChange={o => { if (!o) { onClose(); setError('') } }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog">
          <Dialog.Title>{from ? `Rename ${from}` : 'New file'}</Dialog.Title>
          <form onSubmit={e => { e.preventDefault(); void submit() }}>
            <Field.Root invalid={!!error} className="field">
              <Field.Label>Name</Field.Label>
              <Field.Control value={name} placeholder="garden-wall.ts" spellCheck={false} autoComplete="off" data-1p-ignore onValueChange={v => { setName(v); setError('') }} />
              <Field.Error match={!!error} className="field-error">{error}</Field.Error>
            </Field.Root>
            <div className="dialog-actions">
              <Dialog.Close className="button">Cancel</Dialog.Close>
              <Button type="submit" className="button primary" disabled={busy} focusableWhenDisabled>{from ? 'Rename file' : 'Create file'}</Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function DeleteDialog({ path, open, onClose }: { path: string; open: boolean; onClose: () => void }) {
  const [error, setError] = useState('')
  return (
    <AlertDialog.Root open={open} onOpenChange={o => !o && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="backdrop" />
        <AlertDialog.Popup className="dialog">
          <AlertDialog.Title>Delete {path}?</AlertDialog.Title>
          <AlertDialog.Description>The file is removed from disk. This cannot be undone.</AlertDialog.Description>
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <AlertDialog.Close className="button">Cancel</AlertDialog.Close>
            <Button className="button danger" onClick={() => workspace.remove(path).then(onClose, e => setError(e.message))}>Delete file</Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
