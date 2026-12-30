/** Pisa: two slewing masts, each carrying a folding two-link arm. Placement follows `fk` in core/robot.ts. */
import * as THREE from 'three'
import { ARM, ARMS, HOPPER, WAGON } from '../core/robot.ts'
import type { ArmId, ArmJoints, Pose2 } from '../core/site.ts'
import type { Mats } from './materials.ts'
import { Parts, RAD } from './parts.ts'
import { Wagon, wagonBody } from './wagon.ts'

export type CraneView = { joints: ArmJoints; vibrating: boolean }
export type PisaView = {
  pose: Pose2
  legs: number
  pnp: CraneView & { jaw: number }
  lns: CraneView & { mortar: number; flow: number }
}

/** Heights below are relative to the arm plane: link 1 runs above it, link 2 in it, the tool hangs under it. */
const LINK1_Z = 172
const LEG = { x: WAGON.length / 2 + 62, y: 285, bottom: 120, top: 640, lifted: 85 }

function mastParts(m: Mats) {
  const p = new Parts(), z0 = WAGON.deckZ, top = z0 + ARM.mastHeight, w = 190
  p.cyl(m.red, 128, 118, 34, [0, 0, z0 + 15], 'z', 36)
  p.cyl(m.black, 100, 100, 12, [0, 0, z0 + 36], 'z', 32)
  p.truss(m.alu, [0, 0, z0 + 40], 'z', ARM.mastHeight - 120, w, w, 13, 26, 15)
  // Carriage rails on the working face, smooth cover on the back, counterweight inside.
  for (const s of [-1, 1]) p.box(m.aluDark, [16, 20, ARM.mastHeight - 130], [w / 2 + 6, s * 62, (z0 + top) / 2 - 20])
  p.box(m.alu, [5, w - 24, 820], [-w / 2 - 2, 0, top - 500])
  p.box(m.black, [70, 90, 620], [-20, 0, top - 420])
  p.cyl(m.black, 9, 9, ARM.mastHeight - 140, [w / 2 - 12, 0, (z0 + top) / 2 - 20], 'z', 10)
  // Cap with its pulleys.
  p.taper(m.alu, [262, 236], [236, 210], top - 72, top, { at: [8, 0] })
  p.box(m.alu, [262, 236, 14], [8, 0, top - 78])
  p.soft(m.black, [96, 130, 78], [-84, 0, top - 34], 10)
  for (const s of [-1, 1]) p.cyl(m.black, 34, 34, 12, [104, s * 88, top - 92], 'y', 20)
  return p
}

function link1Parts(m: Mats) {
  const p = new Parts(), z = LINK1_Z, L = ARM.link1
  // Carriage around the mast.
  p.box(m.alu, [14, 210, 250], [116, 0, z - 10])
  for (const s of [-1, 1]) {
    p.box(m.alu, [130, 12, 190], [56, s * 107, z - 10])
    p.cyl(m.black, 16, 16, 8, [10, s * 116, z + 50], 'y', 12)
    p.cyl(m.black, 16, 16, 8, [10, s * 116, z - 70], 'y', 12)
  }
  p.truss(m.alu, [122, 0, z], 'x', L - 202, 118, 124, 4, 15, 12)
  p.box(m.black, [170, 74, 78], [260, 0, z])
  p.soft(m.red, [162, 150, 136], [L - 4, 0, z], 14)
  p.box(m.redDark, [60, 152, 88], [L - 4, 0, z])
  p.cyl(m.black, 62, 62, 18, [L, 0, z - 77], 'z', 28)
  p.hose(m.black, [[118, 90, z + 60], [220, 92, z + 118], [380, 84, z + 112], [L - 40, 60, z + 60]], 9)
  return p
}

function link2Parts(m: Mats) {
  const p = new Parts(), L = ARM.link2
  p.soft(m.red, [168, 152, 154], [0, 0, 5], 14)
  p.box(m.redDark, [62, 154, 100], [0, 0, 5])
  p.truss(m.alu, [80, 0, 0], 'x', L - 172, 118, 124, 5, 15, 12)
  p.box(m.black, [230, 74, 78], [280, 0, 0])
  p.soft(m.red, [196, 196, 176], [L, 0, 2], 20)
  for (const s of [-1, 1]) p.motif(m.redDark, 128, [L, s * 97, 2], [0, s, 0])
  p.motif(m.redDark, 128, [L + 97, 0, 2], [1, 0, 0])
  p.cyl(m.black, 58, 58, 16, [L, 0, -92], 'z', 28)
  return p
}

/** Everything but the jaws. TCP at z = -toolDrop. */
function gripperParts(m: Mats) {
  const p = new Parts(), tcp = -ARMS.pnp.toolDrop
  p.box(m.alu, [130, 130, 12], [0, 0, -106])
  p.truss(m.alu, [0, 0, -330], 'z', 220, 112, 112, 2, 13, 11)
  p.box(m.alu, [136, 150, 12], [0, 0, -334])
  p.soft(m.black, [112, 118, 176], [0, 0, -430], 16)
  for (let i = 0; i < 6; i++) p.box(m.black, [120, 126, 7], [0, 0, -375 - i * 22])
  p.soft(m.black, [54, 70, 110], [-82, 0, -250], 8)
  p.cyl(m.red, 30, 30, 10, [60, 0, -430], 'x', 18)
  p.taper(m.red, [150, 246], [128, 150], tcp + 112, tcp + 188)
  p.box(m.black, [96, 262, 14], [0, 0, tcp + 106])
  for (const s of [-1, 1]) p.cyl(m.aluDark, 7, 7, 256, [s * 34, 0, tcp + 92], 'y', 10)
  p.hose(m.green, [[-60, 40, -180], [-120, 70, -300], [-104, 74, -470], [-56, 60, -540]], 7)
  p.hose(m.black, [[40, 58, -110], [96, 96, -250], [88, 90, -430], [50, 70, -520]], 9)
  return p
}

/** One jaw; its gripping face is the plane y = 0 and it lies on the +Y side. */
function jawParts(m: Mats) {
  const p = new Parts(), tcp = -ARMS.pnp.toolDrop
  p.box(m.black, [92, 5, 40], [0, 2.5, tcp + 30])
  p.box(m.red, [92, 11, 72], [0, 10.5, tcp + 48])
  p.box(m.red, [92, 40, 22], [0, 22, tcp + 92])
  for (const x of [-28, 28]) p.bar(m.redDark, [x, 16, tcp + 52], [x, 40, tcp + 86], 10, 10, [1, 0, 0])
  return p
}

const HOP = (() => {
  const tcp = -ARMS.lns.toolDrop, inlet = tcp + HOPPER.inletAbove
  return { tcp, inlet, shoulder: inlet - 150, throat: tcp + 62, size: HOPPER.inletSize, throatSize: 54 }
})()

function hopperParts(m: Mats) {
  const p = new Parts(), { tcp, inlet, shoulder, throat, size, throatSize } = HOP, open = { open: true }
  p.taper(m.hopper, [size - 12, size - 12], [size, size], shoulder, inlet, open)
  p.taper(m.hopper, [throatSize, throatSize], [size - 12, size - 12], throat, shoulder, open)
  p.taper(m.hopper, [40, 44], [throatSize, throatSize], tcp + 3, throat, open)
  p.taper(m.black, [38, 42], [41, 45], tcp, tcp + 12, open)
  for (const s of [-1, 1]) {
    p.box(m.redDark, [size + 14, 9, 16], [0, s * (size / 2 + 1), inlet - 8])
    p.box(m.redDark, [9, size + 14, 16], [s * (size / 2 + 1), 0, inlet - 8])
  }
  // Hangs from the wrist by a bracket on its back, so the inlet stays open.
  const top = -109, foot = shoulder + 10
  p.box(m.alu, [130, 130, 12], [0, 0, -106])
  p.box(m.alu, [190, 98, 14], [-82, 0, top - 7])
  for (const s of [-1, 1]) {
    p.box(m.alu, [36, 9, top - foot], [-160, s * 44, (top + foot) / 2])
    p.bar(m.alu, [-70, s * 44, top - 8], [-160, s * 44, top - 110], 22, 8, [0, 1, 0])
  }
  for (const z of [-200, -290, inlet - 60]) p.box(m.aluDark, [10, 96, 26], [-160, 0, z])
  p.soft(m.black, [62, 86, 130], [-168, 0, shoulder + 20], 14)
  p.hose(m.black, [[-60, 40, -110], [-196, 70, -190], [-214, 60, -330], [-172, 30, shoulder + 70]], 8)
  // Sight glass.
  p.box(m.glass, [6, 40, 124], [size / 2 + 2, 0, shoulder + 76])
  return p
}

type Crane = { mast: THREE.Group; carriage: THREE.Group; elbow: THREE.Group; wrist: THREE.Group; tool: THREE.Group }

export class PisaModel {
  readonly group: THREE.Group
  private wagon: Wagon
  private legs: THREE.Group
  private cranes: Record<ArmId, Crane>
  private jaws: THREE.Group[] = []
  private level: THREE.Mesh
  private gauge: THREE.Mesh
  private bead: THREE.Mesh

  constructor(m: Mats) {
    const body = new Parts(), feet = new Parts()
    wagonBody(m, body, { frontMotor: false })
    for (const sx of [-1, 1]) {
      body.box(m.alu, [46, 520, 90], [sx * (WAGON.length / 2 + 8), 0, 385])
      body.box(m.alu, [30, 460, 70], [sx * (WAGON.length / 2 + 4), 0, 270])
      for (const sy of [-1, 1]) {
        const x = sx * LEG.x, y = sy * LEG.y
        body.box(m.hazard, [62, 62, LEG.top - LEG.bottom], [x, y, (LEG.top + LEG.bottom) / 2])
        body.soft(m.red, [78, 78, 74], [x, y, LEG.top + 20], 16)
        body.box(m.alu, [70, 70, 14], [x, y, LEG.top - 24])
        body.box(m.alu, [60, 74, 120], [x - sx * 44, y, 345])
        feet.box(m.aluDark, [40, 40, 330], [x, y, 180])
        feet.cyl(m.black, 48, 40, 16, [x, y, 8], 'z', 20)
      }
    }
    body.decal(m.label('Pisa 01'), 150, 38, [WAGON.length / 2 + 32, 0, 385], [1, 0, 0])
    body.soft(m.black, [170, 120, 60], [0, -170, WAGON.deckZ + 14], 10)
    body.soft(m.black, [130, 110, 46], [0, 170, WAGON.deckZ + 10], 10)
    this.wagon = new Wagon(m, body)
    this.group = this.wagon.group
    this.legs = feet.build()
    this.group.add(this.legs)

    const proto = { mast: mastParts(m).build(), link1: link1Parts(m).build(), link2: link2Parts(m).build() }
    const crane = (arm: ArmId, parts: Parts): Crane => {
      const [mast, carriage, elbow, wrist] = Array.from({ length: 4 }, () => new THREE.Group()), tool = parts.build()
      mast.position.set(ARMS[arm].mast.x, ARMS[arm].mast.y, 0)
      elbow.position.x = ARM.link1
      wrist.position.x = ARM.link2
      mast.add(proto.mast.clone(), carriage)
      carriage.add(proto.link1.clone(), elbow)
      elbow.add(proto.link2.clone(), wrist)
      wrist.add(tool)
      this.group.add(mast)
      return { mast, carriage, elbow, wrist, tool }
    }
    this.cranes = { pnp: crane('pnp', gripperParts(m)), lns: crane('lns', hopperParts(m)) }

    const jaw = jawParts(m).build()
    for (const s of [1, -1]) {
      const g = jaw.clone()
      if (s < 0) g.rotation.z = Math.PI
      this.cranes.pnp.tool.add(g)
      this.jaws.push(g)
    }
    this.level = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m.mortar)
    this.gauge = new THREE.Mesh(new THREE.BoxGeometry(4, 32, 1), m.mortar)
    this.bead = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), m.mortar)
    this.cranes.lns.tool.add(this.level, this.gauge, this.bead)
  }

  /** `t` is wall-clock seconds, for shaking and flow. */
  update(s: PisaView, t: number) {
    this.wagon.update(s.pose)
    this.legs.position.z = LEG.lifted * (1 - s.legs)
    for (const arm of ['pnp', 'lns'] as const) {
      const c = this.cranes[arm], v = s[arm], j = v.joints
      c.mast.rotation.z = j.swing * RAD
      c.carriage.position.z = ARM.planeZ0 + j.lift
      c.elbow.rotation.z = j.elbow * RAD
      c.wrist.rotation.z = j.wrist * RAD
      if (v.vibrating) c.tool.position.set(Math.sin(t * 190) * 1.3, Math.sin(t * 233 + 1) * 1.3, 0)
      else c.tool.position.set(0, 0, 0)
    }
    this.jaws[0].position.y = s.pnp.jaw / 2
    this.jaws[1].position.y = -s.pnp.jaw / 2

    const { tcp, inlet, shoulder, throat, size, throatSize } = HOP
    const full = Math.min(1, Math.max(0, s.lns.mortar / HOPPER.capacity))
    this.level.visible = this.gauge.visible = full > 0.005
    // A funnel's volume grows with height cubed: a little mortar already stands high in the throat.
    const z = throat + (inlet - 26 - throat) * Math.cbrt(full * 0.92 + 0.08)
    const side = z > shoulder ? size - 16 : throatSize + (size - 12 - throatSize) * ((z - throat) / (shoulder - throat)) - 5
    this.level.scale.set(side, side, 6)
    this.level.position.z = z
    this.gauge.scale.z = 4 + full * 112
    this.gauge.position.set(size / 2 + 4, 0, shoulder + 17 + this.gauge.scale.z / 2)
    this.bead.visible = s.lns.flow > 0
    if (s.lns.flow > 0) {
      const w = 1 + 0.12 * Math.sin(t * 31)
      this.bead.scale.set(23 * w, 25 / w, 13)
      this.bead.position.z = tcp - 3
    }
  }
}
