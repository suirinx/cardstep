#!/usr/bin/env node
// Pure-Node macOS .icns generator (Windows/Linux/macOS safe, zero Apple tools or external deps).
// Reads desktop/resources/icon.png (512x512 8-bit RGBA PNG) and writes desktop/resources/icon.icns
// containing all 11 standard PNG icon chunks from 16px through 1024px.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..')
const DEFAULT_SRC_PNG = path.join(DESKTOP_DIR, 'resources', 'icon.png')
const DEFAULT_OUT_ICNS = path.join(DESKTOP_DIR, 'resources', 'icon.icns')

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

const ICNS_CHUNKS = [
  { type: 'icp4', size: 16 },
  { type: 'icp5', size: 32 },
  { type: 'ic11', size: 32 },
  { type: 'icp6', size: 64 },
  { type: 'ic12', size: 64 },
  { type: 'ic07', size: 128 },
  { type: 'ic13', size: 256 },
  { type: 'ic08', size: 256 },
  { type: 'ic14', size: 512 },
  { type: 'ic09', size: 512 },
  { type: 'ic10', size: 1024 }
]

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

function makePngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePngRgba(width, height, rgba) {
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
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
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
  if (buf.length < 29 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Source image is not a valid PNG file')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 8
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
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported source PNG format (bitDepth=${bitDepth}, colorType=${colorType})`)
  }
  const bpp = colorType === 6 ? 4 : 3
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

/** Premultiplied area-average downsampler for crisp smaller icon sizes. */
function downsampleRgbaArea(srcRgba, srcW, srcH, dstW, dstH) {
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
      if (avgA > 0 && sumA > 0) {
        dst[outIdx] = Math.max(0, Math.min(255, Math.round(sumR / sumA)))
        dst[outIdx + 1] = Math.max(0, Math.min(255, Math.round(sumG / sumA)))
        dst[outIdx + 2] = Math.max(0, Math.min(255, Math.round(sumB / sumA)))
        dst[outIdx + 3] = Math.max(0, Math.min(255, Math.round(avgA * 255)))
      }
    }
  }
  return dst
}

function cubicWeight(t) {
  const a = Math.abs(t)
  if (a < 1) return 1.5 * a * a * a - 2.5 * a * a + 1
  if (a < 2) return -0.5 * a * a * a + 2.5 * a * a - 4 * a + 2
  return 0
}

/** Premultiplied Catmull-Rom bicubic upsampler for smooth 512px -> 1024px Retina icon. */
function upsampleRgbaBicubic(srcRgba, srcW, srcH, dstW, dstH) {
  const dst = Buffer.alloc(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy = (dy + 0.5) * scaleY - 0.5
    const iy = Math.floor(sy)
    const fy = sy - iy
    const wy = [cubicWeight(fy + 1), cubicWeight(fy), cubicWeight(fy - 1), cubicWeight(fy - 2)]

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx = (dx + 0.5) * scaleX - 0.5
      const ix = Math.floor(sx)
      const fx = sx - ix
      const wx = [cubicWeight(fx + 1), cubicWeight(fx), cubicWeight(fx - 1), cubicWeight(fx - 2)]

      let r = 0
      let g = 0
      let b = 0
      let a = 0

      for (let ky = 0; ky < 4; ky += 1) {
        const y = Math.max(0, Math.min(srcH - 1, iy - 1 + ky))
        const rowOff = y * srcW
        const wY = wy[ky]
        for (let kx = 0; kx < 4; kx += 1) {
          const x = Math.max(0, Math.min(srcW - 1, ix - 1 + kx))
          const w = wY * wx[kx]
          const idx = (rowOff + x) * 4
          const alpha = srcRgba[idx + 3] / 255
          r += srcRgba[idx] * alpha * w
          g += srcRgba[idx + 1] * alpha * w
          b += srcRgba[idx + 2] * alpha * w
          a += alpha * w
        }
      }

      const outIdx = (dy * dstW + dx) * 4
      const clampedA = Math.max(0, Math.min(1, a))
      if (clampedA > 1e-6) {
        dst[outIdx] = Math.max(0, Math.min(255, Math.round(r / clampedA)))
        dst[outIdx + 1] = Math.max(0, Math.min(255, Math.round(g / clampedA)))
        dst[outIdx + 2] = Math.max(0, Math.min(255, Math.round(b / clampedA)))
        dst[outIdx + 3] = Math.max(0, Math.min(255, Math.round(clampedA * 255)))
      }
    }
  }
  return dst
}

function resizeRgba(srcRgba, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return Buffer.from(srcRgba)
  if (dstW < srcW || dstH < srcH) return downsampleRgbaArea(srcRgba, srcW, srcH, dstW, dstH)
  return upsampleRgbaBicubic(srcRgba, srcW, srcH, dstW, dstH)
}

export function encodeIcnsFromPngMap(pngBySize) {
  const chunks = ICNS_CHUNKS.map(({ type, size }) => {
    const png = pngBySize.get(size)
    if (!png || !png.subarray(0, 8).equals(PNG_SIG)) {
      throw new Error(`Missing valid PNG payload for ICNS chunk ${type} (${size}px)`)
    }
    const header = Buffer.alloc(8)
    header.write(type, 0, 4, 'ascii')
    header.writeUInt32BE(8 + png.length, 4)
    return Buffer.concat([header, png])
  })

  const totalLen = 8 + chunks.reduce((sum, c) => sum + c.length, 0)
  const fileHeader = Buffer.alloc(8)
  fileHeader.write('icns', 0, 4, 'ascii')
  fileHeader.writeUInt32BE(totalLen, 4)
  return Buffer.concat([fileHeader, ...chunks])
}

export function generateIcnsFromPngBuffer(srcPngBuf) {
  const decoded = decodePngRgba(srcPngBuf)
  const uniqueSizes = [...new Set(ICNS_CHUNKS.map((c) => c.size))].sort((a, b) => a - b)
  const pngBySize = new Map()

  for (const size of uniqueSizes) {
    if (size === decoded.width && size === decoded.height) {
      pngBySize.set(size, srcPngBuf)
    } else {
      const resized = resizeRgba(decoded.rgba, decoded.width, decoded.height, size, size)
      pngBySize.set(size, encodePngRgba(size, size, resized))
    }
  }

  return encodeIcnsFromPngMap(pngBySize)
}

function main() {
  const srcPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_SRC_PNG
  const outPath = process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_OUT_ICNS

  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing source PNG: ${srcPath}`)
  }

  const srcBuf = fs.readFileSync(srcPath)
  const icnsBuf = generateIcnsFromPngBuffer(srcBuf)
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, icnsBuf)

  console.log(
    `[generate-icns] Generated ${path.relative(REPO_ROOT, outPath)} (${icnsBuf.length} bytes, ${ICNS_CHUNKS.length} chunks: ${ICNS_CHUNKS.map((c) => `${c.type}:${c.size}`).join(', ')})`
  )
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  main()
}
