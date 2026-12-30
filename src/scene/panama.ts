/** Panama: mixes mortar in a tub and pours it into Pisa's hopper down a chute. */
import * as THREE from 'three'
import { PANAMA, WAGON } from '../core/robot.ts'
import type { Panama } from '../core/site.ts'
import type { Mats } from './materials.ts'
import { Parts, RAD, type V3 } from './parts.ts'
import { Wagon, wagonBody } from './wagon.ts'

export type PanamaView = Pick<Panama, 'pose' | 'mortar' | 'paddle' | 'pouring'>

const TUB = { x: 90, bottom: 700, top: 1200, r0: 262, r1: 330 }

export class PanamaModel {
  readonly group: THREE.Group
  private wagon: Wagon
  private level: THREE.Mesh
  private paddle: THREE.Group
  private stream: THREE.Mesh
  private sheet: THREE.Mesh

  constructor(m: Mats) {
    const p = new Parts(), Z = WAGON.deckZ, W = WAGON.width, chute = PANAMA.chute
    wagonBody(m, p, { frontMotor: true })
    // Plinth, rear shelf and back plate.
    p.box(m.alu, [880, W - 60, 130], [150, 0, Z + 62])
    p.box(m.alu, [900, W - 36, 10], [150, 0, Z + 130])
    p.box(m.aluDark, [330, W - 80, 44], [-455, 0, Z + 22])
    for (const s of [-1, 1]) {
      p.box(m.alu, [120, 12, 720], [-272, s * 285, Z + 480])
      p.box(m.alu, [360, 10, 50], [-120, s * 305, TUB.top + 12])
      p.cyl(m.black, 26, 26, 24, [-300, s * 304, TUB.top - 10], 'y', 8)
    }
    p.box(m.alu, [14, 580, 720], [-326, 0, Z + 480])
    // Tub: tapered shell with a rim and a floor.
    const h = TUB.top - TUB.bottom, mid = (TUB.top + TUB.bottom) / 2
    p.cyl(m.tub, TUB.r0, TUB.r1, h, [TUB.x, 0, mid], 'z', 48, true)
    p.cyl(m.tub, TUB.r0 - 12, TUB.r0, 30, [TUB.x, 0, TUB.bottom - 14], 'z', 48)
    p.add(m.black, new THREE.TorusGeometry(TUB.r1, 11, 8, 48), new THREE.Matrix4().setPosition(TUB.x, 0, TUB.top))
    p.cyl(m.black, 150, 120, 90, [TUB.x, 0, 650], 'z', 24)
    // Bridge with the mixer motor under a hood.
    const hx = TUB.x - 40
    p.box(m.alu, [700, 150, 16], [hx, 0, TUB.top + 34])
    p.taper(m.alu, [330, 250], [250, 170], TUB.top + 42, TUB.top + 180, { at: [hx, 0] })
    for (const s of [-1, 1]) p.decal(m.label('Panama 01'), 210, 50, [hx, s * 107, TUB.top + 111], [0, s, 0.29])
    p.decal(m.label('Panama 01'), 150, 38, [hx + 147, 0, TUB.top + 111], [1, 0, 0.29])
    // Front posts with fiducials, looking forwards and sideways.
    let n = 20
    for (const s of [-1, 1]) {
      const x = 442, y = s * 262
      p.box(m.white, [12, 120, 560], [x, y, 920])
      p.box(m.white, [96, 12, 560], [x - 46, s * 322, 920])
      p.box(m.alu, [30, 90, 90], [x - 16, y, 650])
      for (let i = 0; i < 3; i++) {
        p.decal(m.tag(++n), 92, 92, [x + 7.5, y, 760 + i * 160], [1, 0, 0])
        p.decal(m.tag(++n), 82, 82, [x - 46, s * 329.5, 760 + i * 160], [0, s, 0])
      }
    }
    // Chute: an open channel narrowing to its lip.
    const a = { x: TUB.x + TUB.r1 - 40, z: 1085, w: 118 }, b = { x: chute.x, z: chute.z, w: 70 }
    const quad = (q: V3[]) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute([q[0], q[1], q[2], q[0], q[2], q[3]].flat(), 3))
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2))
      g.computeVertexNormals()
      p.add(m.sheet, g)
    }
    quad([[a.x, -a.w, a.z], [b.x, -b.w, b.z], [b.x, b.w, b.z], [a.x, a.w, a.z]])
    for (const s of [-1, 1]) quad([[a.x, s * a.w, a.z], [b.x, s * b.w, b.z], [b.x - 8, s * (b.w + 12), b.z + 60], [a.x, s * (a.w + 16), a.z + 105]])
    for (const s of [-1, 1]) p.bar(m.alu, [470, s * 60, 640], [600, s * 40, 1005], 26, 10, [0, 1, 0])
    p.box(m.black, [70, 160, 110], [475, 0, 665])
    p.hose(m.black, [[500, 50, 690], [560, 80, 760], [520, 90, 880], [430, 70, 960]], 8)
    this.wagon = new Wagon(m, p)
    this.group = this.wagon.group

    this.level = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 48).rotateX(Math.PI / 2), m.mortar)
    this.level.receiveShadow = true
    this.level.position.x = TUB.x
    const mix = new Parts()
    mix.cyl(m.aluDark, 18, 18, h + 20, [0, 0, 20], 'z', 14)
    for (let i = 0; i < 3; i++) {
      const q = (i / 3) * Math.PI * 2, c = Math.cos(q), s = Math.sin(q), z = -h / 2 + 90 + i * 130
      mix.bar(m.aluDark, [0, 0, z], [c * 215, s * 215, z], 22, 14, [0, 0, 1])
      mix.box(m.red, [16, 90, 150], [c * 215, s * 215, z + 30], [0, 0, q + 0.5])
    }
    this.paddle = mix.build()
    this.paddle.position.set(TUB.x, 0, mid)
    this.stream = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.25, 1, 14).rotateX(Math.PI / 2).translate(0, 0, -0.5), m.mortar)
    this.stream.castShadow = true
    const dx = b.x - a.x, dz = b.z - a.z
    this.sheet = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(dx, dz), 84, 16), m.mortar)
    this.sheet.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2 + 8)
    this.sheet.rotation.y = Math.atan2(-dz, dx)
    this.group.add(this.level, this.paddle, this.stream, this.sheet)
  }

  /** `landZ` is where the stream hits: the hopper's mortar, or the ground. */
  update(s: PanamaView, t: number, landZ: number) {
    this.wagon.update(s.pose)
    const f = Math.min(1, Math.max(0, s.mortar / PANAMA.capacity)), h = TUB.top - TUB.bottom
    const up = 8 + f * (h - 110), r = TUB.r0 + (TUB.r1 - TUB.r0) * (up / h) - 2
    this.level.visible = f > 0.002
    this.level.scale.set(r, r, 8)
    this.level.position.z = TUB.bottom + up
    this.paddle.rotation.z = s.paddle * RAD
    this.stream.visible = this.sheet.visible = s.pouring
    if (s.pouring) {
      const w = 26 + 3 * Math.sin(t * 23), z = PANAMA.chute.z + 10
      this.stream.position.set(PANAMA.chute.x + 6, 0, z)
      this.stream.scale.set(w * 0.8, w, Math.max(20, z - landZ))
      this.sheet.scale.y = 1 + 0.06 * Math.sin(t * 17)
    }
  }
}
