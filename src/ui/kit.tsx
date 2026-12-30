import { Button } from '@base-ui/react/button'
import { Select } from '@base-ui/react/select'
import { Tooltip } from '@base-ui/react/tooltip'
import { Check, ChevronDown, type LucideIcon } from 'lucide-react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'

export const Icon = ({ of: Of }: { of: LucideIcon }) => <Of size={14} strokeWidth={1.75} aria-hidden />

export function Tip({ text, children, side }: { text: ReactNode; children: ReactElement; side?: 'top' | 'right' }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children as ReactElement<Record<string, unknown>>} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} side={side} className="layer">
          <Tooltip.Popup className="tip">{text}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

type IconButtonProps = ComponentProps<typeof Button> & { icon: LucideIcon; label: string; keys?: string }
export function IconButton({ icon, label, keys, className = '', ...rest }: IconButtonProps) {
  return (
    <Tip text={<>{label}{keys && <kbd>{keys}</kbd>}</>}>
      <Button focusableWhenDisabled aria-label={label} className={`icon-button ${className}`} {...rest}>
        <Icon of={icon} />
      </Button>
    </Tip>
  )
}

export type Option<T> = { value: T; label: string; note?: string }
type PickProps<T> = { label: string; value: T; options: Option<T>[]; onChange: (v: T) => void; className?: string }
export function Pick<T>({ label, value, options, onChange, className = '' }: PickProps<T>) {
  return (
    <Select.Root value={value} onValueChange={v => onChange(v as T)} items={options}>
      <Select.Trigger className={`select ${className}`} aria-label={label}>
        <Select.Value className="ellipsis" />
        <Select.Icon className="select-icon"><Icon of={ChevronDown} /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="layer" sideOffset={4} alignItemWithTrigger={false}>
          <Select.Popup className="popup">
            {options.map(o => (
              <Select.Item key={String(o.value)} value={o.value} className="item">
                <span className="item-check"><Select.ItemIndicator><Icon of={Check} /></Select.ItemIndicator></span>
                <Select.ItemText>{o.label}</Select.ItemText>
                {o.note && <span className="item-note">{o.note}</span>}
              </Select.Item>
            ))}
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  )
}

/** 93.4 -> `1:33.4`, and 7293.4 -> `2:01:33` */
export const clock = (s: number) => {
  const min = Math.floor(s / 60), two = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return min < 60 ? `${min}:${(Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, '0')}` : `${Math.floor(min / 60)}:${two(min % 60)}:${two(s % 60)}`
}
/** Seconds as a short duration: `820ms`, `4.2s`, `2m 05s`. */
export const duration = (s: number) =>
  s < 1 ? `${Math.round(s * 1000)}ms` : s < 60 ? `${s.toFixed(1)}s` : s >= 3600 ? `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m` : `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s`
