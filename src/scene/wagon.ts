/** The four-wheeled base shared by Pisa, Petra and Panama. */
import * as THREE from 'three'
import { WAGON, wrap } from '../core/robot.ts'
import type { Pose2 } from '../core/site.ts'
import type { Mats } from './materials.ts'
import { Parts, RAD } from './parts.ts'

/** Wheel with its axis along Y and its rim facing +Y. */
function wheel(m: Mats) {
  const p = new Parts(), R = WAGON.wheelRadius, h = WAGON.wheelWidth / 2
  const lathe = (pts: [number, number][], seg: number) => new THREE.LatheGeometry(pts.map(q => new THREE.Vector2(...q)), seg)
  p.add(m.rubber, lathe([[118, -h + 12], [150, -h], [R - 34, -h + 2], [R - 18, -h + 18], [R - 15, 0], [R - 18, h - 18], [R - 34, h - 2], [150, h], [118, h - 12]], 40))
  const lugs = 16
  for (let i = 0; i < lugs * 2; i++) {
    const side = i % 2 ? 1 : -1, a = (i / (lugs * 2)) * Math.PI * 2
    const at = (r: number, y: number, turn = 0) => new THREE.Matrix4().makeRotationY(a + turn).multiply(new THREE.Matrix4().makeTranslation(r, y, 0))
    p.add(m.rubber, new THREE.BoxGeometry(28, 74, 19), at(R - 14, side * 33).multiply(new THREE.Matrix4().makeRotationX(side * 0.62)))
    // Shoulder of the lug, running down the sidewall.
    p.add(m.rubber, new THREE.BoxGeometry(36, 12, 17), at(R - 32, side * (h - 3), -0.1))
  }
  p.add(m.rim, lathe([[0, -h + 24], [116, -h + 14], [116, 0], [122, h - 16], [122, h - 10], [112, 44], [106, 4], [88, 6], [76, 22], [38, 22], [34, 30], [0, 30]], 36))
  p.cyl(m.aluDark, 26, 22, 16, [0, 36, 0], 'y', 16)
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2
    p.cyl(m.black, 7, 7, 8, [Math.cos(a) * 56, 24, Math.sin(a) * 56], 'y', 8)
    p.cyl(m.black, 9, 9, 3, [Math.cos(a + 0.63) * 97, 6, Math.sin(a + 0.63) * 97], 'y', 10)
  }
  return p.build()
}

export function wagonBody(m: Mats, p: Parts, opts: { frontMotor: boolean }) {
  const { length: L, width: W, deckZ: Z, wheelbase, wheelRadius: R } = WAGON
  // Chassis between the wheels, then the chamfered deck over them.
  p.taper(m.alu, [L - 150, 440], [L - 60, 470], 175, 400)
  p.box(m.alu, [L, W, 26], [0, 0, Z - 49])
  p.taper(m.alu, [L, W], [L - 150, W - 170], Z - 36, Z)
  for (const s of [-1, 1]) {
    for (const x of [-1, 1]) p.cyl(m.black, 34, 34, 130, [x * wheelbase / 2, s * 240, R], 'y', 16)
    // Side pod with the emergency stop.
    p.soft(m.black, [120, 60, 104], [0, s * (W / 2 - 14), 372], 10)
    p.cyl(m.red, 34, 38, 20, [0, s * (W / 2 + 26), 380], 'y', 20)
    p.cyl(m.redDark, 17, 17, 22, [0, s * (W / 2 + 28), 380], 'y', 12)
    p.box(m.alu, [150, 40, 70], [0, s * 245, 270])
    p.box(m.amber, [24, 8, 40], [-34, s * 267, 270])
    p.box(m.amber, [24, 8, 40], [34, s * 267, 270])
    for (let i = -5; i <= 5; i++) p.cyl(m.aluDark, 6, 6, 4, [i * 115, s * (W / 2 + 1), Z - 49], 'y', 8)
  }
  if (opts.frontMotor) {
    p.soft(m.red, [60, 300, 210], [L / 2 - 12, 0, 300], 12)
    for (let i = -4; i <= 4; i++) p.box(m.redDark, [6, 250, 7], [L / 2 + 18, 0, 300 + i * 20])
    p.cyl(m.black, 24, 20, 80, [L / 2 + 50, 0, 310], 'x', 14)
    p.soft(m.red, [40, 80, 60], [-L / 2 + 5, 150, 330], 10)
  }
}

export class Wagon {
  readonly group = new THREE.Group()
  private wheels: { spin: THREE.Group; side: number }[] = []
  private last: Pose2 | null = null

  constructor(m: Mats, body: Parts) {
    this.group.add(body.build())
    const proto = wheel(m)
    for (const x of [-1, 1]) for (const side of [-1, 1]) {
      const spin = new THREE.Group(), w = proto.clone()
      if (side < 0) w.rotation.z = Math.PI
      spin.add(w)
      spin.position.set(x * WAGON.wheelbase / 2, side * WAGON.track / 2, WAGON.wheelRadius)
      this.group.add(spin)
      this.wheels.push({ spin, side })
    }
  }

  update(pose: Pose2) {
    this.group.position.set(pose.x, pose.y, 0)
    this.group.rotation.z = pose.heading * RAD
    const l = this.last
    if (l) {
      const a = pose.heading * RAD, dx = pose.x - l.x, dy = pose.y - l.y
      const fwd = dx * Math.cos(a) + dy * Math.sin(a), turn = wrap(pose.heading - l.heading) * RAD
      // Skip jumps through time.
      if (Math.hypot(dx, dy) < 600) for (const w of this.wheels) w.spin.rotation.y += (fwd - w.side * turn * WAGON.track / 2) / WAGON.wheelRadius
    }
    this.last = { ...pose }
  }
}
