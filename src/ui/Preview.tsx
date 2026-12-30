import { Component, Suspense, lazy, type ComponentType, type ReactNode } from 'react'
import type { EngineClient } from '../engine/client.ts'
import { client, picked } from './session.ts'

type SiteViewProps = { client: EngineClient; onPickBrick?: (id: string) => void }
const [load] = Object.values(import.meta.glob<{ SiteView: ComponentType<SiteViewProps> }>('../scene/SiteView.tsx'))
const SiteView = load && lazy(() => load().then(m => ({ default: m.SiteView })))
const pick = (brick: string | null) => { if (brick) picked.set({ brick }) }

class Boundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null }
  static getDerivedStateFromError = (e: Error) => ({ error: e.message })
  render() {
    return this.state.error === null ? this.props.children : (
      <div className="empty">
        <p>The 3D view stopped: {this.state.error}</p>
        <button type="button" className="button" onClick={() => this.setState({ error: null })}>Reload the 3D view</button>
      </div>
    )
  }
}

export function Preview() {
  return (
    <section className="pane preview" aria-label="3D preview">
      <Boundary>
        {SiteView ? <Suspense fallback={<p className="empty">Loading the 3D view</p>}><SiteView client={client} onPickBrick={pick} /></Suspense> : <p className="empty">The 3D view is not built yet.</p>}
      </Boundary>
    </section>
  )
}
