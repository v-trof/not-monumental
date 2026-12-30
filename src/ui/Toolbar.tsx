import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Button } from '@base-ui/react/button'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Pause, Play, RotateCcw, Square, StepBack, StepForward } from 'lucide-react'
import { Icon, IconButton, Pick, Tip, clock } from './kit.tsx'
import { client, entry, isLive, isPast, mode, pauseOrResume, pinned, run, step } from './session.ts'
import { shallow, useSelect, useStore } from './store.ts'
import { workspace } from './workspace.ts'

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16, 32].map(value => ({ value, label: `${value}x` }))

export function Toolbar() {
  const f = useSelect(client.frame, f => ({ live: isLive(f), running: f?.status === 'running', past: isPast(f), speed: f?.speed ?? 1, any: !!f && f.runId > 0 }), shallow)
  const e = useStore(entry), pin = useStore(pinned), m = useStore(mode)
  const files = useStore(workspace.view).files.map(x => x.path)
  const plans = files.filter(p => !p.startsWith('lib/'))
  return (
    <header className="toolbar" role="toolbar" aria-label="Run">
      <h1 className="wordmark">not monumental</h1>
      <Pick
        label="Plan to run" className="plan-pick" value={pin && files.includes(pin) ? pin : ''}
        options={[{ value: '', label: e && !pin ? `Open file: ${e}` : 'Open file' }, ...plans.map(p => ({ value: p, label: p }))]}
        onChange={v => pinned.set(v || null)}
      />
      <Tip text={<>Run from the start of the plan<kbd>Ctrl Enter</kbd></>}>
        <Button className="run" onClick={run} disabled={!e} focusableWhenDisabled><Icon of={Play} />Run</Button>
      </Tip>
      <div className="group">
        <IconButton icon={StepBack} label="Previous command" keys="Shift F10" disabled={!f.any} onClick={() => step(-1)} />
        <IconButton
          icon={f.running ? Pause : Play} label={f.running ? 'Pause' : 'Resume'}
          disabled={!f.live && !f.past} onClick={pauseOrResume}
        />
        <IconButton icon={StepForward} label="Next command" keys="F10" disabled={!f.live && !f.past} onClick={() => step(1)} />
        <IconButton icon={Square} label="Stop" disabled={!f.live} onClick={() => client.send({ type: 'stop' })} />
      </div>
      <Pick label="Speed" className="speed" value={f.speed} options={SPEEDS} onChange={value => client.send({ type: 'speed', value })} />
      <ToggleGroup className="segmented" aria-label="Run starts from" value={[m]} onValueChange={v => v[0] && mode.set(v[0] as typeof m)}>
        <Tip text="Run continues from the bricks and mortar already there"><Toggle value="keep-world">Keep world</Toggle></Tip>
        <Tip text="Run starts from the plan's own site"><Toggle value="fresh">Fresh site</Toggle></Tip>
      </ToggleGroup>
      <ResetWorld />
      <Status />
    </header>
  )
}

function ResetWorld() {
  const any = useSelect(client.frame, f => !!f)
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger className="button" disabled={!any}><Icon of={RotateCcw} />Reset world</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="backdrop" />
        <AlertDialog.Popup className="dialog">
          <AlertDialog.Title>Reset the world?</AlertDialog.Title>
          <AlertDialog.Description>Placed bricks, mortar and the recorded history are lost.</AlertDialog.Description>
          <div className="dialog-actions">
            <AlertDialog.Close className="button">Cancel</AlertDialog.Close>
            <AlertDialog.Close className="button danger" onClick={() => client.send({ type: 'reset-world' })}>Reset world</AlertDialog.Close>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

const STATUS = { idle: 'Ready', running: 'Running', paused: 'Paused', done: 'Done', failed: 'Failed', stopped: 'Stopped' }

function Status() {
  const s = useSelect(client.frame, f => ({ status: f?.status ?? 'idle', message: f?.message, time: clock(f?.world.time ?? 0) }), shallow)
  return (
    <div className="status">
      {s.message && <Tip text={s.message}><span className="status-message" tabIndex={0}>{s.message}</span></Tip>}
      <span className={`status-word ${s.status}`} role="status">{STATUS[s.status]}</span>
      <span className="status-time">{s.time}</span>
    </div>
  )
}
