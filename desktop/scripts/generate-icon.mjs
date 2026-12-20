#!/usr/bin/env node
// Generates the desktop icon set for CardStep from docs/assets/cardstep-master.svg:
//   desktop/resources/icon.ico   (16, 20, 24, 32, 40, 48, 64, 128, 256 px PNG frames, 8-bit RGBA)
//   desktop/resources/icon.png   (512 x 512, 8-bit RGBA)
//   desktop/resources/icon.icns  (macOS 11-chunk PNG container: 16..1024 px)
// Rasterizes with system Chrome / Edge through playwright-core when available, otherwise falls back
// to a pure-Node supersampled SDF renderer of the same emblem geometry.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { encodeIcnsFromPngMap } from './generate-icns.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..')
const SVG_MASTER_PATH = path.join(REPO_ROOT, 'docs', 'assets', 'cardstep-master.svg')
const RESOURCES_DIR = path.join(DESKTOP_DIR, 'resources')

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]

const require = createRequire(import.meta.url)

// ---------------------------------------------------------------------------
// PNG encoder / decoder (zero external image dependencies)
// ---------------------------------------------------------------------------

const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  crcTable[n] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 8-bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride)
  }

  const compressed = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePngRgba(buf) {
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 6
  const idatChunks = []

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + len)
    offset += 12 + len
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      colorType = data[9]
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  const stride = width * bpp
  const decoded = Buffer.alloc(height * stride)

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    const rowIn = y * (stride + 1) + 1
    const rowOut = y * stride
    for (let x = 0; x < stride; x += 1) {
      const v = raw[rowIn + x]
      const a = x >= bpp ? decoded[rowOut + x - bpp] : 0
      const b = y > 0 ? decoded[rowOut - stride + x] : 0
      const c = x >= bpp && y > 0 ? decoded[rowOut - stride + x - bpp] : 0
      let out
      if (filter === 0) out = v
      else if (filter === 1) out = (v + a) & 0xff
      else if (filter === 2) out = (v + b) & 0xff
      else if (filter === 3) out = (v + ((a + b) >> 1)) & 0xff
      else if (filter === 4) out = (v + paethPredictor(a, b, c)) & 0xff
      else throw new Error(`Unsupported PNG filter ${filter}`)
      decoded[rowOut + x] = out
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: decoded }
  }
  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
    rgba[j] = decoded[i]
    rgba[j + 1] = decoded[i + 1]
    rgba[j + 2] = decoded[i + 2]
    rgba[j + 3] = 255
  }
  return { width, height, rgba }
}

/** Premultiplied area-average downsampler for crisp small Windows ICO sizes. */
function resizeRgbaArea(srcRgba, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return Buffer.from(srcRgba)
  const dst = Buffer.alloc(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy0 = dy * scaleY
    const sy1 = (dy + 1) * scaleY
    const yStart = Math.floor(sy0)
    const yEnd = Math.min(srcH - 1, Math.ceil(sy1) - 1)

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx0 = dx * scaleX
      const sx1 = (dx + 1) * scaleX
      const xStart = Math.floor(sx0)
      const xEnd = Math.min(srcW - 1, Math.ceil(sx1) - 1)

      let sumR = 0
      let sumG = 0
      let sumB = 0
      let sumA = 0
      let sumW = 0

      for (let sy = yStart; sy <= yEnd; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        for (let sx = xStart; sx <= xEnd; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
          if (wx <= 0) continue
          const w = wx * wy
          const idx = (sy * srcW + sx) * 4
          const a = srcRgba[idx + 3] / 255
          sumR += srcRgba[idx] * a * w
          sumG += srcRgba[idx + 1] * a * w
          sumB += srcRgba[idx + 2] * a * w
          sumA += a * w
          sumW += w
        }
      }

      const outIdx = (dy * dstW + dx) * 4
      const avgA = sumW > 0 ? sumA / sumW : 0
      if (avgA > 0) {
        dst[outIdx] = Math.min(255, Math.round(sumR / sumA))
        dst[outIdx + 1] = Math.min(255, Math.round(sumG / sumA))
        dst[outIdx + 2] = Math.min(255, Math.round(sumB / sumA))
        dst[outIdx + 3] = Math.min(255, Math.round(avgA * 255))
      }
    }
  }
  return dst
}

function encodeIco(pngEntries) {
  const count = pngEntries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  const dirEntries = []
  let offset = 6 + count * 16
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size
    entry[1] = size >= 256 ? 0 : size
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    dirEntries.push(entry)
    offset += png.length
  }
  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)])
}

// ---------------------------------------------------------------------------
// SVG rasterizer via playwright-core + system Chrome / Edge
// ---------------------------------------------------------------------------

function findChromiumExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean)
  return candidates.find((p) => fs.existsSync(p)) || null
}

function loadPlaywright() {
  for (const base of [DESKTOP_DIR, REPO_ROOT]) {
    try {
      return createRequire(path.join(base, 'package.json'))('playwright-core')
    } catch {
      // try next resolution base
    }
  }
  try {
    return require('playwright-core')
  } catch {
    return null
  }
}

async function renderSvgMasterWithChromium(svgText) {
  const exe = findChromiumExecutable()
  if (!exe) return null
  const playwright = loadPlaywright()
  if (!playwright) return null

  const browser = await playwright.chromium.launch({
    executablePath: exe,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu']
  })
  try {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 1024 },
      deviceScaleFactor: 1
    })
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;width:1024px;height:1024px;overflow:hidden;">${svgText}</body></html>`
    )
    const masterPng = await page.screenshot({
      type: 'png',
      omitBackground: true,
      clip: { x: 0, y: 0, width: 1024, height: 1024 }
    })
    return masterPng
  } finally {
    await browser.close()
  }
}

// ---------------------------------------------------------------------------
// Pure-Node fallback: supersampled SDF renderer of the same card-step emblem
// ---------------------------------------------------------------------------

const OBSIDIAN = [14, 18, 20]
const CARD_W = 440
const CARD_H = 280
const CARD_R = 44
const GAP = 7 // half of the 14px obsidian separator stroke
const CARDS = [
  // front-most first so the sampler can stop at the first hit
  { x: 196, y: 468, from: [243, 235, 216], to: [233, 219, 180] },
  { x: 292, y: 372, from: [224, 197, 132], to: [214, 184, 114] },
  { x: 388, y: 276, from: [196, 160, 82], to: [184, 146, 66] }
]
const CHIP = { x: 244, y: 516, w: 88, h: 66, r: 14 }
const STEP_POINTS = [[420, 700], [476, 700], [476, 660], [532, 660], [532, 620], [588, 620]]
const STEP_HALF_WIDTH = 11
const GOLD_DEEP = [184, 146, 66]

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r
  const qy = Math.abs(py - cy) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

function sdSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t))
}

function mix(a, b, t) {
  return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t)
}

function sampleEmblem(u, v) {
  const x = u * 1024
  const y = v * 1024

  if (sdRoundedBox(x, y, 512, 512, 496, 496, 224) > 0) return [0, 0, 0, 0]

  for (let i = 0; i < CARDS.length; i += 1) {
    const card = CARDS[i]
    const d = sdRoundedBox(x, y, card.x + CARD_W / 2, card.y + CARD_H / 2, CARD_W / 2, CARD_H / 2, CARD_R)
    if (d > GAP) continue
    if (d > -GAP) return [...OBSIDIAN, 1]
    if (i === 0) {
      if (sdRoundedBox(x, y, CHIP.x + CHIP.w / 2, CHIP.y + CHIP.h / 2, CHIP.w / 2, CHIP.h / 2, CHIP.r) <= 0) {
        return [...GOLD_DEEP, 1]
      }
      for (let s = 0; s + 1 < STEP_POINTS.length; s += 1) {
        const [ax, ay] = STEP_POINTS[s]
        const [bx, by] = STEP_POINTS[s + 1]
        if (sdSegment(x, y, ax, ay, bx, by) <= STEP_HALF_WIDTH) return [...GOLD_DEEP, 1]
      }
    }
    const t = Math.max(0, Math.min(1, ((x - card.x) / CARD_W + (y - card.y) / CARD_H) / 2))
    return [...mix(card.from, card.to, t), 1]
  }

  const t = Math.max(0, Math.min(1, (y - 16) / 992))
  return [...mix([22, 28, 32], OBSIDIAN, t), 1]
}

function renderFallbackPng(size) {
  const rgba = Buffer.alloc(size * size * 4)
  const ss = size <= 64 ? 4 : 2
  const inv = 1 / (ss * ss)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const [cr, cg, cb, ca] = sampleEmblem((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size)
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca
        }
      }
      const idx = (y * size + x) * 4
      const avgA = a * inv
      if (avgA > 0) {
        rgba[idx] = Math.round(r / a)
        rgba[idx + 1] = Math.round(g / a)
        rgba[idx + 2] = Math.round(b / a)
        rgba[idx + 3] = Math.round(avgA * 255)
      }
    }
  }
  return encodePng(size, size, rgba)
}

async function main() {
  const forceFallback = process.argv.includes('--fallback')
  if (!fs.existsSync(SVG_MASTER_PATH)) {
    throw new Error(`Missing SVG master at ${path.relative(REPO_ROOT, SVG_MASTER_PATH)}`)
  }
  const svgText = fs.readFileSync(SVG_MASTER_PATH, 'utf8')
  fs.mkdirSync(RESOURCES_DIR, { recursive: true })

  let master
  const rendered = forceFallback ? null : await renderSvgMasterWithChromium(svgText)
  if (rendered) {
    master = decodePngRgba(rendered)
    console.log('Rasterized 1024px SVG master via Chromium.')
  } else {
    console.log(
      forceFallback
        ? 'Fallback requested; using pure-Node supersampled SDF renderer.'
        : 'Chromium unavailable; using pure-Node supersampled SDF renderer.'
    )
    master = decodePngRgba(renderFallbackPng(1024))
  }

  // 1. Windows 9-size ICO (16, 20, 24, 32, 40, 48, 64, 128, 256)
  const icoEntries = ICO_SIZES.map((size) => {
    const resized = resizeRgbaArea(master.rgba, master.width, master.height, size, size)
    return { size, png: encodePng(size, size, resized) }
  })
  const icoBuf = encodeIco(icoEntries)
  const icoPath = path.join(RESOURCES_DIR, 'icon.ico')
  fs.writeFileSync(icoPath, icoBuf)

  // 2. Desktop 512x512 RGBA PNG
  const rgba512 = resizeRgbaArea(master.rgba, master.width, master.height, 512, 512)
  const png512 = encodePng(512, 512, rgba512)
  const pngPath = path.join(RESOURCES_DIR, 'icon.png')
  fs.writeFileSync(pngPath, png512)

  // 3. macOS 11-chunk ICNS (16..1024 px PNG chunks)
  const pngBySize = new Map([
    [512, png512],
    [1024, encodePng(1024, 1024, master.width === 1024 && master.height === 1024
      ? master.rgba
      : resizeRgbaArea(master.rgba, master.width, master.height, 1024, 1024))]
  ])
  for (const size of [16, 32, 64, 128, 256]) {
    const existing = icoEntries.find((entry) => entry.size === size)
    pngBySize.set(
      size,
      existing ? existing.png : encodePng(size, size, resizeRgbaArea(master.rgba, master.width, master.height, size, size))
    )
  }
  const icnsBuf = encodeIcnsFromPngMap(pngBySize)
  const icnsPath = path.join(RESOURCES_DIR, 'icon.icns')
  fs.writeFileSync(icnsPath, icnsBuf)

  console.log(
    `Generated ${path.relative(REPO_ROOT, icoPath)} (${icoBuf.length} bytes, ${ICO_SIZES.length} sizes), ` +
      `${path.relative(REPO_ROOT, pngPath)} (${png512.length} bytes, 512x512) and ` +
      `${path.relative(REPO_ROOT, icnsPath)} (${icnsBuf.length} bytes, 11 chunks).`
  )
}

main().catch((err) => {
  console.error('[generate-icon] FAILED:', err)
  process.exit(1)
})
