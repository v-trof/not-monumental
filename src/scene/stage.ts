/** The three.js side of the viewport: owns the renderer, turns frames into pictures. No React. */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { HOPPER, PANAMA, toSite, fk } from '../core/robot.ts'
import { brickIn, type Pose3, type Site, type Size, type Slot } from '../core/site.ts'
import type { Frame } from '../engine/protocol.ts'
import { machines, pose3, type MachinesView } from './interpolate.ts'
import { brickShade, hash, makeMats, rng, type Mats } from './materials.ts'
import { PanamaModel } from './panama.ts'
import { Pool, RAD } from './parts.ts'
import { PetraModel } from './petra.ts'
import { PisaModel } from './pisa.ts'
import { yardModel } from './yard.ts'

export type ViewPreset = 'fit' | 'front' | 'top'

const SKY = { top: 0x0a1550, horizon: 0x16308c }
/** Frames this many ticks apart are played as motion; bigger gaps are jumps through time. */
const MAX_GAP = 10
const GIZMO = 76
const FIT_DIR = new THREE.Vector3(-0.62, 0.55, -1).normalize()
const MM = 0.001

/** Site millimetres to three's metres, Y up. */
const toWorld = (x: number, y: number, z: number, out = new THREE.Vector3()) => out.set(x * MM, z * MM, -y * MM)

const Z_AXIS = new THREE.Vector3(0, 0, 1)
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color()
const _pose: Pose3 = { x: 0, y: 0, z: 0, yaw: 0 }
/** Matrix of a unit cube filling a box whose bottom-centre is at `pose`. */
const boxMatrix = (pose: Pose3, size: Size, grow = 0) =>
  _m.compose(_p.set(pose.x, pose.y, pose.z + size.h / 2), _q.setFromAxisAngle(Z_AXIS, pose.yaw * RAD), _s.set(size.l + grow, size.w + grow, size.h + grow))

/** A lump: a soft cube with an uneven skin. */
function lumpGeometry() {
  const g = new RoundedBoxGeometry(1, 1, 1, 4, 0.3), p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const k = 1 + 0.045 * (Math.sin(x * 11 + y * 7) + Math.sin(y * 13 - z * 9 + 1) + Math.sin(z * 8 + x * 6 + 2)) - 0.03
    p.setXYZ(i, x * k, y * k, z)
  }
  g.computeVertexNormals()
  return g
}

const EDGES = (() => {
  const c = (i: number): [number, number, number] => [(i & 1) - 0.5, ((i >> 1) & 1) - 0.5, (i >> 2) - 0.5]
  const out: [number, number, number][] = []
  for (let i = 0; i < 8; i++) for (const b of [1, 2, 4]) if (!(i & b)) out.push(c(i), c(i | b))
  return out
})()
const edgeGeometry = (matrices: THREE.Matrix4[]) => {
  const a = new Float32Array(matrices.length * EDGES.length * 3), v = new THREE.Vector3()
  let n = 0
  for (const m of matrices) for (const e of EDGES) { v.set(...e).applyMatrix4(m).toArray(a, n); n += 3 }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(a, 3))
}

export class Stage {
  readonly canvas: HTMLCanvasElement
  /** Called after each picture, for overlays that track the scene. */
  onRender?: () => void
  /** Called when a click picks a brick, or nothing. */
  onPick?: (id: string | null) => void

  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private root = new THREE.Group()
  private camera = new THREE.PerspectiveCamera(32, 1, 0.05, 90)
  private controls: OrbitControls
  private sun = new THREE.DirectionalLight(0xfff3e2, 2.9)
  private mats: Mats = makeMats()
  private env: THREE.WebGLRenderTarget
  private gizmo = makeGizmo()

  private brickGeo = new RoundedBoxGeometry(1, 1, 1, 2, 0.035)
  private pisa: PisaModel
  private petra: PetraModel | null = null
  private panama: PanamaModel | null = null
  private yard: THREE.Group | null = null
  private yardKey = ''
  private bricks: Pool
  private lumps: Pool
  private brickIds: string[] = []

  private ghosts = new THREE.Group()
  private ghostLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  private nextLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  private nextFill: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  private selection: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  private ghostKey = ''
  private ghostWorld: Site | null = null
  private ghostAt = -1e9

  private prev: Frame | null = null
  private cur: Frame | null = null
  private arrived = 0
  private interval = 33
  private settled = false
  private dirty = true
  private raf = 0
  private visible = true
  private width = 0
  private height = 0

  private selected: string | null = null
  private following = false
  private followed: THREE.Vector3 | null = null
  private touched = false
  private framedWall = ''
  private tween: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; start: number } | null = null
  private down: { x: number; y: number; id: number } | null = null
  private abort = new AbortController()

  constructor(private host: HTMLElement) {
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.canvas = r.domElement
    r.setPixelRatio(Math.min(2, devicePixelRatio))
    r.toneMapping = THREE.NeutralToneMapping
    r.shadowMap.enabled = true
    r.shadowMap.type = THREE.PCFShadowMap
    r.shadowMap.autoUpdate = false
    r.autoClear = false
    host.prepend(this.canvas)
    if (import.meta.env.DEV) Object.assign(this.canvas, { stage: this })

    const pmrem = new THREE.PMREMGenerator(r), room = new RoomEnvironment()
    this.env = pmrem.fromScene(room, 0.04)
    room.dispose()
    pmrem.dispose()
    this.scene.environment = this.env.texture
    this.scene.environmentIntensity = 0.7
    this.scene.fog = new THREE.Fog(SKY.horizon, 9, 26)
    this.scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x1c3f6e, 0.35), makeSky(), makeFloor(this.env.texture))
    const s = this.sun
    s.castShadow = true
    s.shadow.mapSize.set(2048, 2048)
    s.shadow.radius = 3
    s.shadow.bias = -0.0004
    s.shadow.normalBias = 0.012
    this.scene.add(s, s.target)

    // Site coordinates live under `root`: millimetres, Z up.
    this.root.rotation.x = -Math.PI / 2
    this.root.scale.setScalar(MM)
    this.scene.add(this.root)
    this.pisa = new PisaModel(this.mats)
    this.pisa.group.visible = false
    this.root.add(this.pisa.group)
    this.bricks = new Pool(this.root, this.brickGeo, this.mats.brick, 128)
    this.lumps = new Pool(this.root, lumpGeometry(), this.mats.mortar, 256)

    const line = (color: number, opacity: number, depthTest = true) => {
      const l = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color, opacity, transparent: true, depthTest, depthWrite: false }))
      l.frustumCulled = false
      return l
    }
    this.ghostLines = line(0x7fe4ea, 0.3)
    this.nextLines = line(0xffd166, 1, false)
    this.nextFill = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffc94d, transparent: true, opacity: 0.22, depthWrite: false }))
    this.nextFill.matrixAutoUpdate = false
    this.ghosts.add(this.ghostLines, this.nextLines, this.nextFill)
    this.selection = line(0xffffff, 1, false)
    this.selection.geometry = edgeGeometry([new THREE.Matrix4()])
    this.selection.matrixAutoUpdate = false
    this.selection.visible = false
    this.selection.renderOrder = 5
    this.root.add(this.ghosts, this.selection)

    this.camera.position.set(-2.4, 2.4, -5.2)
    const c = this.controls = new OrbitControls(this.camera, this.canvas)
    c.target.set(0.8, 0.8, 0)
    c.enableDamping = true
    c.dampingFactor = 0.12
    c.minDistance = 0.4
    c.maxDistance = 22
    c.maxPolarAngle = Math.PI / 2 - 0.02
    c.zoomToCursor = true
    c.addEventListener('change', () => { this.dirty = true })
    c.addEventListener('start', () => { this.touched = true; this.tween = null })

    const on = { signal: this.abort.signal }
    this.canvas.addEventListener('pointerdown', e => { this.down = e.button === 0 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null }, on)
    this.canvas.addEventListener('pointerup', e => {
      const d = this.down
      this.down = null
      if (d && d.id === e.pointerId && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) this.pick(e.clientX, e.clientY)
    }, on)
    const resize = new ResizeObserver(() => this.resize())
    const seen = new IntersectionObserver(e => { this.visible = e[e.length - 1].isIntersecting; this.dirty = true })
    resize.observe(host)
    seen.observe(host)
    this.abort.signal.addEventListener('abort', () => { resize.disconnect(); seen.disconnect() })
    this.resize()
    this.raf = requestAnimationFrame(this.loop)
  }

  dispose() {
    cancelAnimationFrame(this.raf)
    this.abort.abort()
    this.controls.dispose()
    const mats = new Set<THREE.Material>(), geos = new Set<THREE.BufferGeometry>()
    for (const s of [this.scene, this.gizmo.scene]) s.traverse(o => {
      const m = o as THREE.Mesh
      if (m.geometry) geos.add(m.geometry)
      if (m.material) for (const x of [m.material].flat()) mats.add(x)
      if (o instanceof THREE.InstancedMesh) o.dispose()
    })
    for (const m of Object.values(this.mats)) if (m instanceof THREE.Material) mats.add(m)
    for (const g of geos) g.dispose()
    for (const m of mats) {
      for (const t of Object.values(m)) if (t instanceof THREE.Texture) t.dispose()
      m.dispose()
    }
    this.sun.dispose()
    this.env.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.canvas.remove()
  }

  // --- Input ---------------------------------------------------------------

  setFrame(f: Frame | null) {
    const now = performance.now(), c = this.cur
    // While simulating everything, jump: animating would draw all the time.
    if (f && c && !f.simulating && f.tick > c.tick && f.tick - c.tick <= MAX_GAP) {
      const dt = now - this.arrived
      if (dt < 200) this.interval += (dt - this.interval) * 0.2
      this.prev = c
      this.arrived = now
    } else if (f?.tick !== c?.tick) this.prev = null
    this.cur = f
    this.settled = false
    if (f) this.autoFrame(f.world)
  }

  setGhosts(on: boolean) {
    this.ghosts.visible = on
    this.dirty = true
  }

  setFollow(on: boolean) {
    this.following = on
    this.followed = null
    const p = this.cur?.world.pisa.pose
    if (!on || !p) return
    this.touched = true
    const target = toWorld(p.x, p.y, 1100), dir = this.camera.position.clone().sub(this.controls.target)
    this.flyTo(target.clone().add(dir.setLength(Math.min(dir.length(), 6.5))), target)
  }

  select(id: string | null) {
    this.selected = id
    this.settled = false
  }

  view(v: ViewPreset, instant = false) {
    const points = this.outline()
    if (!points.length) return
    const dir = v === 'fit' ? FIT_DIR.clone() : v === 'front' ? new THREE.Vector3(0, 0.06, -1) : new THREE.Vector3(0, 1, -0.001)
    this.frame(points, dir.normalize(), 0.9, instant)
    this.touched = v !== 'fit'
  }

  /** Where a brick is on screen, relative to the host, or null. */
  brickOnScreen(id: string): { x: number; y: number } | null {
    const b = this.cur?.world.bricks[id]
    if (!b) return null
    toWorld(b.pose.x, b.pose.y, b.pose.z + b.size.h, _p).project(this.camera)
    if (_p.z > 1) return null
    return { x: (_p.x + 1) / 2 * this.width, y: (1 - _p.y) / 2 * this.height }
  }

  /** Unit vector away from the camera along the ground, in the site frame. */
  awayFromCamera(): { x: number; y: number } {
    this.camera.getWorldDirection(_p)
    const l = Math.hypot(_p.x, _p.z)
    return l < 1e-3 ? { x: 0, y: 1 } : { x: _p.x / l, y: -_p.z / l }
  }

  hasBrick = (id: string) => !!this.cur?.world.bricks[id]

  // --- Camera --------------------------------------------------------------

  /** Points that enclose everything worth seeing. */
  private outline() {
    const w = this.cur?.world, out: THREE.Vector3[] = []
    if (!w) return out
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, top = 0
    for (const { pose: p, size } of w.wall.slots) {
      x0 = Math.min(x0, p.x - size.l / 2); x1 = Math.max(x1, p.x + size.l / 2)
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); top = Math.max(top, p.z + size.h)
    }
    if (x1 > x0) for (const x of [x0, x1]) for (const y of [y0, y1]) out.push(toWorld(x, y, 0), toWorld(x, y, top))
    const around = (p: { x: number; y: number }, r: number, h: number) => {
      for (const x of [-r, r]) for (const y of [-r, r]) out.push(toWorld(p.x + x, p.y + y, 0), toWorld(p.x + x, p.y + y, h))
    }
    around(w.pisa.pose, 600, 2650)
    // Not the ones that are off to the yard.
    const here = (p: { x: number; y: number }) => Math.hypot(p.x - w.pisa.pose.x, p.y - w.pisa.pose.y) < 4000
    if (w.petra && here(w.petra.pose)) around(w.petra.pose, 600, 1150)
    if (w.panama && here(w.panama.pose)) around(w.panama.pose, 600, 1350)
    return out
  }

  /** Look along -dir from just far enough to see all points. */
  private frame(points: THREE.Vector3[], dir: THREE.Vector3, margin: number, instant: boolean) {
    const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(right)
    const mid = (axis: THREE.Vector3) => {
      const d = points.map(p => p.dot(axis))
      return (Math.min(...d) + Math.max(...d)) / 2
    }
    const target = new THREE.Vector3().addScaledVector(right, mid(right)).addScaledVector(up, mid(up)).addScaledVector(dir, mid(dir))
    const ty = Math.tan(this.camera.fov * RAD / 2) * margin, tx = ty * this.camera.aspect
    let dist = 1
    for (const p of points) {
      _p.copy(p).sub(target)
      dist = Math.max(dist, _p.dot(dir) + Math.max(Math.abs(_p.dot(right)) / tx, Math.abs(_p.dot(up)) / ty))
    }
    const eye = target.clone().addScaledVector(dir, Math.min(dist, 21))
    if (!instant) return this.flyTo(eye, target)
    this.tween = null
    this.camera.position.copy(eye)
    this.controls.target.copy(target)
    this.controls.update()
    this.dirty = true
  }

  private flyTo(eye: THREE.Vector3, target: THREE.Vector3) {
    this.tween = { from: [this.camera.position.clone(), this.controls.target.clone()], to: [eye, target], start: performance.now() }
  }

  /** Frame the site when it first appears or its wall changes, unless the user has moved the camera. */
  private autoFrame(w: Site) {
    const s = w.wall.slots, last = s[s.length - 1]
    const key = `${s.length}:${s[0]?.pose.x}:${last?.pose.x}:${last?.pose.z}:${!!w.petra}:${!!w.panama}`
    if (!this.width) return
    if (key === this.framedWall) {
      if (this.touched || this.following || this.tween) return
      // A robot drove out of the picture: step back.
      const points = this.outline()
      if (points.some(p => { _p.copy(p).project(this.camera); return Math.abs(_p.x) > 1 || Math.abs(_p.y) > 1 })) this.frame(points, FIT_DIR, 0.75, false)
      return
    }
    const first = !this.framedWall
    this.framedWall = key
    if (!this.touched && !this.following) this.view('fit', first)
  }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight
    if (w === this.width && h === this.height) return
    this.width = w; this.height = h
    if (!w || !h) return
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    if (this.cur) {
      this.autoFrame(this.cur.world)
      if (!this.touched && !this.following) this.view('fit', true)
    }
    // Draw right away: resizing cleared the canvas.
    this.dirty = true
    this.draw()
  }

  private pick(cx: number, cy: number) {
    const r = this.canvas.getBoundingClientRect(), ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, 1 - ((cy - r.top) / r.height) * 2), this.camera)
    const hit = ray.intersectObject(this.bricks.mesh, false)[0]
    this.onPick?.(hit?.instanceId !== undefined ? this.brickIds[hit.instanceId] ?? null : null)
  }

  // --- Frame loop ----------------------------------------------------------

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop)
    if (!this.visible || !this.width || !this.height) return
    const f = this.cur
    if (f) {
      const a = this.prev ? Math.min(1, Math.max(0, (performance.now() - this.arrived) / this.interval)) : 1
      const w = f.world, moving = f.status === 'running' && !f.simulating && f.tick === f.lastTick
      const alive = moving && (w.pisa.pnp.vibrating || w.pisa.lns.vibrating || w.pisa.lns.flow > 0 || w.panama?.pouring)
      if (!this.settled || alive) {
        this.apply(this.prev?.world ?? w, w, a, moving ? now / 1000 : 0)
        this.settled = a >= 1
        this.dirty = true
        this.renderer.shadowMap.needsUpdate = true
      }
      this.updateGhosts(w, now)
    }
    if (this.tween) {
      const { from, to, start } = this.tween, k = Math.min(1, (now - start) / 450), e = 1 - (1 - k) ** 3
      this.camera.position.lerpVectors(from[0], to[0], e)
      this.controls.target.lerpVectors(from[1], to[1], e)
      if (k >= 1) this.tween = null
      this.dirty = true
    }
    this.controls.update()
    if (this.dirty) this.draw()
  }

  private draw() {
    this.dirty = false
    const r = this.renderer, away = this.camera.position.distanceTo(this.controls.target), fog = this.scene.fog as THREE.Fog
    // Keep the site itself clear of the fog however far back we stand.
    fog.near = away + 3
    fog.far = away + 22
    r.setViewport(0, 0, this.width, this.height)
    r.clear()
    r.render(this.scene, this.camera)
    // Axis gizmo in the bottom right corner.
    const g = this.gizmo
    g.camera.quaternion.copy(this.camera.quaternion)
    g.camera.position.set(0, 0, 5).applyQuaternion(this.camera.quaternion)
    r.clearDepth()
    r.setViewport(this.width - GIZMO - 8, 8, GIZMO, GIZMO)
    r.render(g.scene, g.camera)
    this.onRender?.()
  }

  private apply(a: Site, b: Site, t: number, clock: number) {
    const v = machines(a, b, t)
    this.pisa.group.visible = true
    this.pisa.update(v.pisa, clock)
    if (v.petra) {
      if (!this.petra) this.root.add((this.petra = new PetraModel(this.mats, this.brickGeo)).group)
      this.petra.update(v.petra)
    }
    if (this.petra) this.petra.group.visible = !!v.petra
    if (v.panama) {
      if (!this.panama) this.root.add((this.panama = new PanamaModel(this.mats)).group)
      this.panama.update(v.panama, clock, v.panama.pouring ? landing(v) : 0)
    }
    if (this.panama) this.panama.group.visible = !!v.panama
    this.applyYard(b)
    this.applyBricks(a, b, t)
    this.applyMortar(a, b, t)

    const p = v.pisa.pose, at = toWorld(p.x, p.y, 0)
    if (this.following && !this.tween) {
      if (this.followed) {
        const d = _p.copy(at).sub(this.followed)
        this.camera.position.add(d)
        this.controls.target.add(d)
      }
      this.followed = at.clone()
    }
    // Shadows cover the area around Pisa; snap so they do not shimmer while it drives.
    const c = this.sun.target.position.set(Math.round(at.x * 2) / 2, 0.6, Math.round(at.z * 2) / 2 - 0.3)
    this.sun.position.copy(c).add(_p.set(-4, 7, -3.8))
    const cam = this.sun.shadow.camera
    if (cam.right !== 4.6) {
      cam.left = cam.bottom = -4.6; cam.right = cam.top = 4.6; cam.near = 1; cam.far = 17
      cam.updateProjectionMatrix()
    }
  }

  private applyYard({ yard }: Site) {
    const key = yard ? JSON.stringify(yard) : ''
    if (key === this.yardKey) return
    this.yardKey = key
    if (this.yard) {
      this.root.remove(this.yard)
      // The brick shape and all materials are shared.
      this.yard.traverse(o => { if (o instanceof THREE.InstancedMesh) o.dispose(); else if (o instanceof THREE.Mesh) o.geometry.dispose() })
    }
    this.yard = yard && yardModel(this.mats, this.brickGeo, yard)
    if (this.yard) this.root.add(this.yard)
  }

  private applyBricks(a: Site, b: Site, t: number) {
    const ids = this.brickIds
    ids.length = 0
    for (const id in b.bricks) ids.push(id)
    this.bricks.begin(ids.length)
    const mesh = this.bricks.mesh
    let marked = false
    for (let i = 0; i < ids.length; i++) {
      const k = b.bricks[ids[i]], was = a.bricks[ids[i]]
      const pose = was && was !== k ? pose3(was.pose, k.pose, t, _pose) : k.pose
      mesh.setMatrixAt(i, boxMatrix(pose, k.size))
      brickShade(ids[i], k.color, _c)
      if (ids[i] === this.selected) {
        _c.lerp(new THREE.Color(0xffffff), 0.25)
        this.selection.matrix.copy(boxMatrix(pose, k.size, 6))
        this.selection.matrixWorldNeedsUpdate = true
        marked = true
      }
      mesh.setColorAt(i, _c)
    }
    this.selection.visible = marked
    this.bricks.end()
  }

  private applyMortar(a: Site, b: Site, t: number) {
    let n = 0
    for (const _ in b.mortar) n++
    this.lumps.begin(n)
    const mesh = this.lumps.mesh, size: Size = { l: 0, w: 0, h: 0 }
    let i = 0
    for (const id in b.mortar) {
      const k = b.mortar[id], was = a.mortar[id] ?? k
      size.l = was.size.l + (k.size.l - was.size.l) * t
      size.w = was.size.w + (k.size.w - was.size.w) * t
      size.h = was.size.h + (k.size.h - was.size.h) * t
      mesh.setMatrixAt(i, boxMatrix(pose3(was.pose, k.pose, t, _pose), size))
      const r = rng(hash(id))
      mesh.setColorAt(i++, _c.setScalar(0.88 + r() * 0.14))
    }
    this.lumps.end()
  }

  /** Outlines of the bricks still to be laid. Checking every slot is slow, so do it a few times a second. */
  private updateGhosts(w: Site, now: number) {
    if (w === this.ghostWorld || !this.ghosts.visible || now - this.ghostAt < 300) return
    this.ghostWorld = w
    this.ghostAt = now
    const open: Slot[] = w.wall.slots.filter(s => !brickIn(w, s))
    const s0 = w.wall.slots[0]
    const key = `${w.wall.slots.length}:${s0?.pose.x}:${s0?.pose.y}:${open.map(s => `${s.id}${s.pose.x | 0}`).join()}`
    if (key === this.ghostKey) return
    this.ghostKey = key
    this.ghostLines.geometry.dispose()
    this.ghostLines.geometry = edgeGeometry(open.slice(1).map(s => boxMatrix(s.pose, s.size).clone()))
    const next = open[0]
    this.nextLines.visible = this.nextFill.visible = !!next
    if (next) {
      const m = boxMatrix(next.pose, next.size, 2)
      this.nextLines.geometry.dispose()
      this.nextLines.geometry = edgeGeometry([m.clone()])
      this.nextFill.matrix.copy(m)
      this.nextFill.matrixWorldNeedsUpdate = true
    }
    this.dirty = true
  }
}

/** Height at which Panama's stream lands: in the hopper if it is under the chute, else on the ground. */
function landing(v: MachinesView) {
  const at = toSite(v.panama!.pose, PANAMA.chute), tool = fk(v.pisa.pose, 'lns', v.pisa.lns.joints).tool
  return Math.hypot(at.x - tool.x, at.y - tool.y) < HOPPER.inletSize * 0.7 ? tool.z + 120 + (v.pisa.lns.mortar / HOPPER.capacity) * (HOPPER.inletAbove - 160) : 0
}

function makeSky() {
  const g = new THREE.SphereGeometry(60, 32, 24), p = g.attributes.position, c = new Float32Array(p.count * 3)
  const lo = new THREE.Color(SKY.horizon), hi = new THREE.Color(SKY.top)
  for (let i = 0; i < p.count; i++) _c.copy(lo).lerp(hi, Math.min(1, Math.max(0, p.getY(i) / 32))).toArray(c, i * 3)
  g.setAttribute('color', new THREE.BufferAttribute(c, 3))
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }))
}

function makeFloor(env: THREE.Texture) {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const g = c.getContext('2d')!
  g.fillStyle = '#1a6797'; g.fillRect(0, 0, 256, 256)
  g.fillStyle = '#2597a2'; g.fillRect(0, 0, 128, 128); g.fillRect(128, 128, 128, 128)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = 16
  // Tiles are half a metre.
  t.repeat.set(80, 80)
  const m = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ map: t, roughness: 0.85, envMap: env, envMapIntensity: 0.12 }))
  m.rotation.x = -Math.PI / 2
  m.receiveShadow = true
  return m
}

/** X along the wall, Y towards it, Z up. */
function makeGizmo() {
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 20), root = new THREE.Group()
  root.rotation.x = -Math.PI / 2
  scene.add(root)
  for (const [name, color, dir] of [['X', '#ff5a5f', [1, 0, 0]], ['Y', '#5fd38a', [0, 1, 0]], ['Z', '#6aa8ff', [0, 0, 1]]] as const) {
    const d = new THREE.Vector3(...dir), mat = new THREE.MeshBasicMaterial({ color, toneMapped: false })
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.9, 10), mat)
    bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d)
    bar.position.copy(d).multiplyScalar(0.45)
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const g = c.getContext('2d')!
    g.fillStyle = color; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill()
    g.fillStyle = '#0a1238'; g.font = '700 38px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(name, 32, 35)
    const map = new THREE.CanvasTexture(c)
    map.colorSpace = THREE.SRGBColorSpace
    const tip = new THREE.Sprite(new THREE.SpriteMaterial({ map, toneMapped: false }))
    tip.scale.setScalar(0.5)
    tip.position.copy(d).multiplyScalar(1.1)
    root.add(bar, tip)
  }
  return { scene, camera }
}
