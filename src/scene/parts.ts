/** Builds machines out of simple shapes and merges them into one mesh per material. Z up, millimetres. */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

export type V3 = [number, number, number]
type Axis = 'x' | 'y' | 'z'
const v = (a: V3) => new THREE.Vector3(...a)

export class Parts {
  private by = new Map<THREE.Material, THREE.BufferGeometry[]>()

  add(mat: THREE.Material, geo: THREE.BufferGeometry, m?: THREE.Matrix4) {
    const g = geo.index ? geo.toNonIndexed() : geo
    if (g !== geo) geo.dispose()
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k)
    if (m) g.applyMatrix4(m)
    const list = this.by.get(mat)
    if (list) list.push(g)
    else this.by.set(mat, [g])
    return this
  }

  private place(p: V3, r: V3 = [0, 0, 0]) {
    return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...r)).setPosition(...p)
  }

  box(mat: THREE.Material, size: V3, at: V3, rot?: V3) {
    return this.add(mat, new THREE.BoxGeometry(...size), this.place(at, rot))
  }
  /** Box with rounded edges. */
  soft(mat: THREE.Material, size: V3, at: V3, radius = 12) {
    return this.add(mat, new RoundedBoxGeometry(...size, 2, radius), this.place(at))
  }
  /** Cylinder or cone along an axis; `r1` is the radius at the positive end. */
  cyl(mat: THREE.Material, r0: number, r1: number, len: number, at: V3, axis: Axis = 'z', seg = 24, open = false) {
    const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, open)
    if (axis === 'z') g.rotateX(Math.PI / 2)
    else if (axis === 'x') g.rotateZ(-Math.PI / 2)
    return this.add(mat, g, this.place(at))
  }
  /** Four-sided block whose top may differ from its bottom in size and position. `open` leaves out top and bottom. */
  taper(mat: THREE.Material, bottom: [number, number], top: [number, number], z0: number, z1: number, o: { at?: [number, number]; shift?: [number, number]; open?: boolean } = {}) {
    const g = new THREE.BoxGeometry(1, 1, 1).toNonIndexed()
    const p = g.attributes.position, at = o.at ?? [0, 0], shift = o.shift ?? [0, 0]
    for (let i = 0; i < p.count; i++) {
      const up = p.getZ(i) > 0, s = up ? top : bottom, k = up ? 1 : 0
      p.setXYZ(i, at[0] + shift[0] * k + p.getX(i) * s[0], at[1] + shift[1] * k + p.getY(i) * s[1], up ? z1 : z0)
    }
    g.computeVertexNormals()
    if (!o.open) return this.add(mat, g)
    // Faces run px, nx, py, ny, pz, nz with six vertices each; drop the last two.
    const cut = new THREE.BufferGeometry()
    for (const k of ['position', 'normal', 'uv']) {
      const a = g.attributes[k]
      cut.setAttribute(k, new THREE.BufferAttribute((a.array as Float32Array).slice(0, 24 * a.itemSize), a.itemSize))
    }
    return this.add(mat, cut)
  }
  /** Flat bar from a to b; `normal` is the direction of its thickness. */
  bar(mat: THREE.Material, a: V3, b: V3, width: number, thick: number, normal: V3) {
    const x = v(b).sub(v(a)), len = x.length()
    x.normalize()
    const y = v(normal).cross(x).normalize(), z = new THREE.Vector3().crossVectors(x, y)
    const m = new THREE.Matrix4().makeBasis(x, y, z).setPosition(v(a).add(v(b)).multiplyScalar(0.5))
    return this.add(mat, new THREE.BoxGeometry(len, width, thick), m)
  }
  /** Lattice beam starting at `a`: four rails with crossed plates on every side. */
  truss(mat: THREE.Material, a: V3, axis: 'x' | 'z', len: number, w: number, h: number, bays: number, rail = 16, brace = 12) {
    // Local frame: along, across (w), up (h).
    const dir = (l: number, s: number, t: number): V3 => axis === 'z' ? [s, t, l] : [l, s, t]
    const map = (l: number, s: number, t: number): V3 => {
      const d = dir(l, s, t)
      return [a[0] + d[0], a[1] + d[1], a[2] + d[2]]
    }
    for (const s of [-1, 1]) for (const t of [-1, 1])
      this.bar(mat, map(0, (s * (w - rail)) / 2, (t * (h - rail)) / 2), map(len, (s * (w - rail)) / 2, (t * (h - rail)) / 2), rail, rail, dir(0, 0, 1))
    const step = len / bays
    for (const side of [-1, 1]) {
      const s = (side * (w - 8)) / 2, t = (side * (h - 8)) / 2, sw = w / 2 - rail, th = h / 2 - rail
      for (let i = 0; i <= bays; i++) {
        const l = Math.min(len - brace / 2, Math.max(brace / 2, i * step))
        this.bar(mat, map(l, s, -th), map(l, s, th), brace, 6, dir(0, 1, 0))
        this.bar(mat, map(l, -sw, t), map(l, sw, t), brace, 6, dir(0, 0, 1))
        if (i === bays) break
        for (const f of [-1, 1]) {
          this.bar(mat, map(i * step, s, -f * th), map((i + 1) * step, s, f * th), brace, 5, dir(0, 1, 0))
          this.bar(mat, map(i * step, -f * sw, t), map((i + 1) * step, f * sw, t), brace, 5, dir(0, 0, 1))
        }
      }
    }
    return this
  }
  /** Flat sticker facing `normal`, upright. */
  decal(mat: THREE.Material, w: number, h: number, at: V3, normal: V3) {
    const n = v(normal).normalize()
    const up = Math.abs(n.z) > 0.9 ? new THREE.Vector3(-1, 0, 0) : new THREE.Vector3(0, 0, 1)
    const right = new THREE.Vector3().crossVectors(up, n).normalize()
    const m = new THREE.Matrix4().makeBasis(right, n.clone().cross(right), n).setPosition(...at)
    return this.add(mat, new THREE.PlaneGeometry(w, h), m)
  }
  /** Raised "NM" on an upright face. */
  motif(mat: THREE.Material, size: number, at: V3, normal: V3) {
    const letter = (pts: [number, number][]) => new THREE.Shape(pts.map(p => new THREE.Vector2(...p)))
    const n = letter([[-1, -.6], [-1, .6], [-.72, .6], [-.38, -.05], [-.38, .6], [-.12, .6], [-.12, -.6], [-.4, -.6], [-.74, .05], [-.74, -.6]])
    const m = letter([[.02, -.6], [.02, .6], [.3, .6], [.51, .15], [.72, .6], [1, .6], [1, -.6], [.76, -.6], [.76, .1], [.58, -.28], [.44, -.28], [.26, .1], [.26, -.6]])
    const g = new THREE.ExtrudeGeometry([n, m], { depth: 0.12, bevelEnabled: false })
    g.scale(size / 2, size / 2, size / 2)
    const z = v(normal), up = new THREE.Vector3(0, 0, 1)
    return this.add(mat, g, new THREE.Matrix4().makeBasis(up.clone().cross(z), up, z).setPosition(...at))
  }
  /** Bent hose through points. */
  hose(mat: THREE.Material, pts: V3[], r: number) {
    return this.add(mat, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(v)), pts.length * 6, r, 8))
  }

  build(): THREE.Group {
    const g = new THREE.Group()
    for (const [mat, list] of this.by) {
      const mesh = new THREE.Mesh(mergeGeometries(list), mat)
      for (const x of list) x.dispose()
      mesh.castShadow = mesh.receiveShadow = true
      g.add(mesh)
    }
    return g
  }
}

/** A growing pool of instances. */
export class Pool {
  mesh: THREE.InstancedMesh
  constructor(private parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, cap = 64, private colored = true) {
    this.mesh = this.make(geo, mat, cap)
  }
  private make(geo: THREE.BufferGeometry, mat: THREE.Material, cap: number) {
    const m = new THREE.InstancedMesh(geo, mat, cap)
    if (this.colored) m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3)
    m.castShadow = m.receiveShadow = true
    m.frustumCulled = false
    m.count = 0
    this.parent.add(m)
    return m
  }
  /** Start writing `n` instances. */
  begin(n: number) {
    if (n > this.mesh.instanceMatrix.count) {
      const old = this.mesh
      old.removeFromParent()
      this.mesh = this.make(old.geometry, old.material as THREE.Material, Math.ceil(n * 1.6))
      old.dispose()
    }
    this.mesh.count = n
  }
  end() {
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    // Picking recomputes these.
    this.mesh.boundingSphere = null
    this.mesh.boundingBox = null
  }
}

export const RAD = Math.PI / 180
