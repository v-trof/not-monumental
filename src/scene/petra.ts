/** Petra: carries 128 bricks in eight bays and hands them out one at a time on its front tray. */
import * as THREE from 'three'
import { PETRA, WAGON } from '../core/robot.ts'
import { WAAL, type Bay, type Petra } from '../core/site.ts'
import { brickShade, type Mats } from './materials.ts'
import { Parts, Pool } from './parts.ts'
import { Wagon, wagonBody } from './wagon.ts'

export type PetraView = Pick<Petra, 'pose' | 'bays' | 'dispense'>

/** Each bay is two columns of eight; four bays a side. Bricks point outwards. */
const COL = { pitch: 124, x0: -548, y: 238, z: 596 }
const SIDE_BAYS = PETRA.bays / 2
const LAYER = WAAL.h + 1
const HALF_L = (WAAL.l - 10) / 2
const FRAME = { back: -622, front: COL.x0 + COL.pitch * (SIDE_BAYS * 2 - 0.5) + 14, y: 350, top: 1090 }

const lengthOf = (b: Bay) => b.half ? HALF_L : WAAL.l
const column = (bay: number, k: number) => ({
  x: COL.x0 + ((bay % SIDE_BAYS) * 2 + k) * COL.pitch,
  side: bay < SIDE_BAYS ? 1 : -1,
})
const ease = (v: number) => { const c = Math.min(1, Math.max(0, v)); return c * c * (3 - 2 * c) }

export class PetraModel {
  readonly group: THREE.Group
  private wagon: Wagon
  private bricks: Pool
  private lift: THREE.Group
  private puller: THREE.Group
  private carried: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  private key = ''

  constructor(m: Mats, brickGeo: THREE.BufferGeometry) {
    const p = new Parts(), { front, back, y: Y, top } = FRAME, mid = (front + back) / 2, len = front - back, tray = PETRA.tray
    const wallH = top - COL.z, wallZ = (top + COL.z) / 2
    wagonBody(m, p, { frontMotor: true })
    // Trough.
    p.taper(m.alu, [WAGON.length - 60, WAGON.width - 90], [WAGON.length + 30, WAGON.width + 30], WAGON.deckZ, COL.z - 22, { shift: [15, 0] })
    p.box(m.alu, [WAGON.length + 38, WAGON.width + 38, 16], [15, 0, COL.z - 12])
    // Posts between the columns.
    for (let i = 0; i <= SIDE_BAYS * 2; i++) {
      const x = COL.x0 + (i - 0.5) * COL.pitch
      for (const s of [-1, 1]) {
        p.box(m.alu, [13, 24, wallH], [x, s * (Y - 10), wallZ])
        p.box(m.alu, [5, 210, wallH], [x, s * COL.y, wallZ])
      }
    }
    for (const s of [-1, 1]) {
      p.box(m.alu, [len, 16, 40], [mid, s * (Y - 8), top - 10])
      p.box(m.alu, [len, 14, 14], [mid, s * (Y - 2), COL.z + 2])
      // Front cheeks either side of the lift, and its rails.
      p.box(m.alu, [14, 226, wallH], [front, s * 239, wallZ])
      p.box(m.black, [26, 26, wallH - 20], [front - 6, s * 110, wallZ - 10])
      p.cyl(m.aluDark, 8, 8, wallH - 30, [front + 14, s * 110, wallZ - 10], 'z', 10)
    }
    p.box(m.alu, [10, 2 * Y, wallH], [back, 0, wallZ])
    p.box(m.black, [40, 236, 26], [front - 4, 0, top - 28])
    // Tray: thin and flush, so the jaws can close on the brick.
    p.box(m.alu, [96, 236, 10], [tray.x, 0, tray.z - 5])
    p.box(m.black, [90, 150, 20], [tray.x - 50, 0, tray.z - 22])
    // Steps with fiducials beside it.
    let n = 0
    for (const s of [-1, 1]) {
      p.box(m.black, [118, 144, 110], [tray.x - 164, s * 262, 648])
      p.box(m.alu, [150, 150, 10], [tray.x - 158, s * 262, 706])
      p.box(m.alu, [150, 150, 10], [tray.x - 158, s * 262, 649])
      for (let i = -1; i <= 1; i++) for (const z of [620, 677]) p.decal(m.tag(++n), 42, 42, [tray.x - 103, s * 262 + i * 46, z], [1, 0, 0])
      p.decal(m.tag(++n), 60, 60, [tray.x - 130, s * 262, 713], [0, 0, 1])
      p.decal(m.tag(++n), 42, 42, [tray.x - 150, s * 336, 677], [0, s, 0])
    }
    p.decal(m.label('Petra 01'), 210, 52, [WAGON.length / 2 + 18, 0, COL.z - 62], [1, 0, -0.35])
    // Roof: a dark tarp with a rolled canvas rim.
    p.taper(m.tarp, [len + 40, 2 * Y - 10], [len - 40, 2 * Y - 160], top + 12, top + 58, { at: [mid, 0] })
    const r = 32
    for (const s of [-1, 1]) {
      p.add(m.canvas, new THREE.CapsuleGeometry(r, len + 40, 6, 14), new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(mid, s * (Y + 6), top + 22))
      for (const x of [back + 230, front - 230]) p.add(m.black, new THREE.TorusGeometry(r + 2, 4, 6, 20), new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(x, s * (Y + 6), top + 22))
    }
    for (const x of [back - 12, front + 14]) p.add(m.canvas, new THREE.CapsuleGeometry(r, 2 * Y - 30, 6, 14), new THREE.Matrix4().setPosition(x, 0, top + 26))
    this.wagon = new Wagon(m, p)
    this.group = this.wagon.group

    // The lift stage rides up and down; the puller on it runs to the bays and out to the tray.
    this.lift = new Parts().box(m.black, [34, 200, 46], [0, 0, -34]).soft(m.black, [50, 90, 60], [-26, 0, -60], 10).build()
    this.puller = new Parts().box(m.aluDark, [94, 214, 6], [0, 0, -4]).box(m.red, [12, 120, 26], [-58, 0, 8]).build()
    this.group.add(this.lift, this.puller)
    this.carried = new THREE.Mesh(brickGeo, m.brick.clone())
    this.carried.rotation.z = Math.PI / 2
    this.carried.position.z = WAAL.h / 2
    this.carried.castShadow = true
    this.puller.add(this.carried)
    this.bricks = new Pool(this.group, brickGeo, m.brick, PETRA.bays * PETRA.perBay)
  }

  update(s: PetraView) {
    this.wagon.update(s.pose)
    const key = s.bays.map(b => `${b.color}${b.half ? 'h' : ''}${b.count}`).join()
    if (key !== this.key) {
      this.key = key
      this.fill(s.bays)
    }
    const home = { x: FRAME.front + 56, z: PETRA.tray.z + 12 }
    let { x, z } = home
    this.carried.visible = false
    const d = s.dispense, bay = d && s.bays[d.bay]
    if (d && bay) {
      const at = { x: column(d.bay, bay.count % 2).x, z: COL.z + 6 + Math.max(0, Math.ceil(bay.count / 2) - 1) * LAYER }
      const q = d.progress
      // Rise, run in, take a brick, run out, lower, push out onto the tray.
      const up = ease(q / 0.15) - ease((q - 0.68) / 0.18), run = ease((q - 0.12) / 0.28) - ease((q - 0.46) / 0.26), out = ease((q - 0.84) / 0.16)
      z = home.z + (at.z - home.z) * up - (home.z - PETRA.tray.z) * out
      x = home.x + (at.x - home.x) * run + (PETRA.tray.x - home.x) * out
      // At 1 the engine puts a real brick on the tray.
      this.carried.visible = q > 0.43 && q < 1
      this.carried.scale.set(lengthOf(bay), WAAL.w, WAAL.h)
      brickShade(`bay${d.bay}`, bay.color, this.carried.material.color)
    }
    this.lift.position.set(FRAME.front + 24, 0, z)
    this.puller.position.set(x, 0, z)
  }

  private fill(bays: Bay[]) {
    const list = bays.flatMap((bay, i) => Array.from({ length: Math.min(bay.count, PETRA.perBay) }, (_, k) => ({ bay, i, k })))
    this.bricks.begin(list.length)
    const m = new THREE.Matrix4(), c = new THREE.Color(), q = new THREE.Quaternion(), e = new THREE.Euler()
    list.forEach(({ bay, i, k }, n) => {
      const col = column(i, k % 2), l = lengthOf(bay)
      brickShade(`petra-${i}-${k}`, bay.color, c)
      e.set(0, 0, Math.PI / 2 + ((k * 7 + i * 3) % 5 - 2) * 0.008)
      // Half bricks stand at the outside, where they can be seen.
      const y = col.side * (COL.y + (WAAL.l - l) / 2)
      m.compose(new THREE.Vector3(col.x, y, COL.z + 4 + Math.floor(k / 2) * LAYER + WAAL.h / 2), q.setFromEuler(e), new THREE.Vector3(l, WAAL.w, WAAL.h))
      this.bricks.mesh.setMatrixAt(n, m)
      this.bricks.mesh.setColorAt(n, c)
    })
    this.bricks.end()
  }
}
