/** Materials and procedural textures. One set per stage, so a stage can dispose what it made. */
import * as THREE from 'three'
import type { BrickColor } from '../core/site.ts'

/** Small deterministic random generator (mulberry32). */
export const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
export const hash = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

const canvasTexture = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true) => {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  draw(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  if (srgb) t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

/** Speckle over soft blotches; `lo`..`hi` grey. */
const noiseTexture = (seed: number, size: number, lo: number, hi: number, pits: number, srgb: boolean) =>
  canvasTexture(size, size, g => {
    const r = rng(seed)
    const mid = (lo + hi) / 2
    g.fillStyle = `rgb(${mid},${mid},${mid})`
    g.fillRect(0, 0, size, size)
    for (let i = 0; i < 260; i++) {
      const v = Math.round(lo + r() * (hi - lo)), rad = size * (0.02 + r() * 0.09)
      g.fillStyle = `rgba(${v},${v},${v},.3)`
      g.beginPath(); g.ellipse(r() * size, r() * size, rad * 1.6, rad, r() * 3, 0, 7); g.fill()
    }
    const img = g.getImageData(0, 0, size, size)
    for (let i = 0; i < img.data.length; i += 4) {
      const d = (r() - 0.5) * (hi - lo) * 0.55
      for (let k = 0; k < 3; k++) img.data[i + k] += d
    }
    g.putImageData(img, 0, 0)
    for (let i = 0; i < pits; i++) {
      const v = Math.round(lo * 0.55)
      g.fillStyle = `rgba(${v},${v},${v},.75)`
      g.beginPath(); g.ellipse(r() * size, r() * size, 1 + r() * 3, 0.7 + r() * 1.4, r() * 3, 0, 7); g.fill()
    }
  }, srgb)

export const BRICK_COLORS: Record<BrickColor, number> = { red: 0x96503f, dark: 0x4c4344, buff: 0xc4a67c }

/** A brick's own shade: its colour, nudged per id. */
export const brickShade = (id: string, color: BrickColor, out: THREE.Color) => {
  const r = rng(hash(id))
  return out.set(BRICK_COLORS[color]).offsetHSL((r() - 0.5) * 0.018, (r() - 0.5) * 0.08, (r() - 0.5) * 0.09)
}

export type Mats = ReturnType<typeof makeMats>

export function makeMats() {
  const std = (color: number, roughness: number, metalness = 0, more: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more })
  const stickers = new Map<string, THREE.MeshStandardMaterial>()
  const sticker = (key: string, make: () => THREE.Texture) => {
    let m = stickers.get(key)
    if (!m) stickers.set(key, m = new THREE.MeshStandardMaterial({ map: make(), roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
    return m
  }
  const hazard = canvasTexture(64, 64, g => {
    g.fillStyle = '#f2c81e'; g.fillRect(0, 0, 64, 64)
    g.fillStyle = '#17181a'
    for (const o of [-64, 0]) {
      g.beginPath(); g.moveTo(o, 64); g.lineTo(o + 32, 64); g.lineTo(o + 96, 0); g.lineTo(o + 64, 0); g.fill()
    }
  })
  hazard.wrapS = hazard.wrapT = THREE.RepeatWrapping
  hazard.repeat.set(1, 5)
  const brickMap = noiseTexture(7, 256, 185, 255, 60, true)
  const brickBump = noiseTexture(7, 256, 60, 210, 160, false)
  const mortarBump = noiseTexture(21, 128, 40, 220, 40, false)
  const weave = canvasTexture(64, 64, g => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64)
    g.fillStyle = 'rgba(120,110,95,.35)'
    for (let i = 0; i < 64; i += 4) { g.fillRect(i, 0, 1, 64); g.fillRect(0, i, 64, 1) }
  })
  weave.wrapS = weave.wrapT = THREE.RepeatWrapping
  weave.repeat.set(3, 3)

  return {
    alu: std(0xd3d7da, 0.36, 0.8),
    aluDark: std(0x959a9f, 0.42, 0.8),
    /** Sheet metal seen from both sides. */
    sheet: std(0x959a9f, 0.42, 0.8, { side: THREE.DoubleSide }),
    red: std(0xe0202c, 0.42),
    redDark: std(0xa9141f, 0.5),
    black: std(0x1a1c1f, 0.5, 0.1),
    tub: std(0x24272a, 0.38, 0, { side: THREE.DoubleSide }),
    hopper: std(0xe0202c, 0.42, 0, { side: THREE.DoubleSide }),
    rubber: std(0x26262a, 0.92),
    rim: std(0xd9dcdf, 0.3, 0.75),
    hazard: std(0xffffff, 0.55, 0, { map: hazard }),
    white: std(0xf2f2ef, 0.55),
    canvas: std(0xe9e2d2, 0.95, 0, { map: weave }),
    tarp: std(0x4a5054, 0.75),
    green: std(0x35c04a, 0.5),
    amber: std(0xf08a1c, 0.4, 0, { emissive: 0x6a2c00 }),
    glass: std(0x0c0e10, 0.15, 0, { transparent: true, opacity: 0.55 }),
    mortar: std(0x8d8b86, 0.95, 0, { bumpMap: mortarBump, bumpScale: 1.4 }),
    brick: std(0xffffff, 0.88, 0, { map: brickMap, bumpMap: brickBump, bumpScale: 1.6 }),
    /** Orange name sticker. */
    label: (text: string) => sticker(`label:${text}`, () => canvasTexture(256, 64, g => {
      g.fillStyle = '#f4521e'; g.fillRect(0, 0, 256, 64)
      g.fillStyle = '#fff'; g.fillRect(8, 10, 44, 44)
      const r = rng(hash(text)); g.fillStyle = '#17181a'
      for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) if (r() > 0.5) g.fillRect(11 + x * 5.5, 13 + y * 5.5, 5.5, 5.5)
      g.fillStyle = '#fff'; g.font = '600 36px system-ui, sans-serif'; g.textBaseline = 'middle'
      g.fillText(text, 64, 34, 184)
    })),
    /** Fiducial marker. */
    tag: (n: number) => sticker(`tag:${n}`, () => {
      const t = canvasTexture(80, 80, g => {
        g.fillStyle = '#fafafa'; g.fillRect(0, 0, 80, 80)
        g.fillStyle = '#101113'; g.fillRect(8, 8, 64, 64)
        const r = rng(n * 7919 + 13); g.fillStyle = '#fafafa'
        for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (r() > 0.52) g.fillRect(16 + x * 8, 16 + y * 8, 8, 8)
      })
      t.magFilter = THREE.NearestFilter
      return t
    }),
  }
}
