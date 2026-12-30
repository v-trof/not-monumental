import { useRef, useSyncExternalStore } from 'react'
import { Store } from '../engine/client.ts'

export { Store }
type Readable<T> = Pick<Store<T>, 'get' | 'subscribe'>

export const useStore = <T,>(s: Readable<T>) => useSyncExternalStore(s.subscribe, s.get)

export const shallow = (a: any, b: any) => {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every(k => Object.is(a[k], b[k]))
}

/** Re-renders only when the selected value changes. */
export function useSelect<T, S>(s: Readable<T>, select: (v: T) => S, same: (a: S, b: S) => boolean = Object.is): S {
  const last = useRef<{ v: S } | null>(null)
  return useSyncExternalStore(s.subscribe, () => {
    const v = select(s.get())
    if (!last.current || !same(last.current.v, v)) last.current = { v }
    return last.current.v
  })
}

/** A store that follows another at most `hz` times a second, and always ends on the latest value. */
export function throttled<T>(src: Readable<T>, hz: number): Store<T> {
  const out = new Store(src.get())
  let timer: ReturnType<typeof setTimeout> | undefined, last = 0
  src.subscribe(() => {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      last = performance.now()
      out.set(src.get())
    }, Math.max(0, 1000 / hz - (performance.now() - last)))
  })
  return out
}

/** A store kept in localStorage. */
export function persisted<T>(key: string, initial: T): Store<T> {
  let v = initial
  try { v = JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial } catch { /* start over */ }
  const s = new Store(v)
  s.subscribe(() => localStorage.setItem(key, JSON.stringify(s.get())))
  return s
}
