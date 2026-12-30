/** The supply yard: pallets of bricks where Petra stops, a mortar silo where Panama does. */
import * as THREE from 'three'
import { WAAL, type Yard } from '../core/site.ts'
import { brickShade, type Mats } from './materials.ts'
import { Parts, RAD } from './parts.ts'

/** Middle of the stock, behind the robot's place. */
const BEHIND = -1500

function pallets(m: Mats, geo: THREE.BufferGeometry) {
  const g = new THREE.Group(), p = new Parts(), at: { x: number; y: number; z: number; dark: boolean }[] = []
  for (const side of [-1, 1]) {
    const y0 = side * 620
    for (const x of [-420, 0, 420]) p.box(m.canvas, [110, 1000, 90], [BEHIND + x, y0, 45])
    for (let i = -3; i <= 3; i++) p.box(m.canvas, [980, 100, 22], [BEHIND, y0 + i * 148, 101])
    for (let k = 0; k < 12; k++) for (let i = 0; i < 4; i++) for (let j = 0; j < 9; j++) {
      // The nearest corner has been used already.
      if (k > 8 && i > 1 && j < 5) continue
      at.push({ x: BEHIND + (i - 1.5) * (WAAL.l + 6), y: y0 + (j - 4) * (WAAL.w + 4), z: 112 + (k + 0.5) * (WAAL.h + 1), dark: side > 0 && k < 9 })
    }
  }
  const mesh = new THREE.InstancedMesh(geo, m.brick, at.length), mat = new THREE.Matrix4(), c = new THREE.Color()
  at.forEach((b, i) => {
    mesh.setMatrixAt(i, mat.makeScale(WAAL.l, WAAL.w, WAAL.h).setPosition(b.x, b.y, b.z))
    brickShade(`yard-${i}`, b.dark ? 'dark' : 'red', c)
    mesh.setColorAt(i, c)
  })
  mesh.castShadow = mesh.receiveShadow = true
  g.add(p.build(), mesh)
  return g
}

function silo(m: Mats) {
  const p = new Parts(), x = BEHIND + 150
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    p.box(m.redDark, [90, 90, 1500], [x + sx * 520, sy * 520, 750])
    p.box(m.black, [200, 200, 20], [x + sx * 520, sy * 520, 10])
  }
  for (const s of [-1, 1]) {
    p.box(m.redDark, [1040, 60, 90], [x, s * 520, 1000])
    p.box(m.redDark, [60, 1040, 90], [x + s * 520, 0, 1000])
  }
  p.cyl(m.alu, 160, 690, 700, [x, 0, 1450], 'z', 40)
  p.cyl(m.alu, 690, 690, 1300, [x, 0, 2450], 'z', 40)
  p.cyl(m.aluDark, 690, 240, 180, [x, 0, 3190], 'z', 40)
  // The outlet reaches over Panama's tub.
  p.cyl(m.black, 170, 170, 160, [x, 0, 1330], 'z', 24)
  p.bar(m.aluDark, [x, 0, 1330], [-120, 0, 1560], 150, 150, [0, 0, 1])
  p.cyl(m.black, 95, 80, 170, [-100, 0, 1500], 'z', 20)
  return p.build()
}

export function yardModel(m: Mats, brickGeo: THREE.BufferGeometry, yard: Yard) {
  const g = new THREE.Group()
  for (const [part, at] of [[pallets(m, brickGeo), yard.bricks], [silo(m), yard.mortar]] as const) {
    part.position.set(at.x, at.y, 0)
    part.rotation.z = at.heading * RAD
    g.add(part)
  }
  return g
}
