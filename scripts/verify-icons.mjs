#!/usr/bin/env node
// Desktop icon verification: SVG master, Windows 9-size ICO and 512px PNG.
// Android launcher resources are verified by the Android build and lint.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

const SVG_REL = 'docs/assets/cardstep-master.svg'
const EXPECTED_ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const REQUIRED_COLORS = ['#0E1214', '#161C20', '#D6B872', '#B89242', '#F3EBD8']
const REQUIRED_GROUP_IDS = ['cs-bg', 'cs-cards', 'cs-step']

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const errors = []

function assert(cond, msg) {
  if (!cond) errors.push(msg)
}

function parsePngHeader(buf, label) {
  if (buf.length < 29 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    errors.push(`${label}: invalid PNG signature`)
    return null
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii')
  if (ihdrType !== 'IHDR') {
    errors.push(`${label}: missing IHDR chunk`)
    return null
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25]
  }
}

function checkSvgMaster() {
  const svgPath = path.join(REPO_ROOT, ...SVG_REL.split('/'))
  if (!fs.existsSync(svgPath)) {
    errors.push(`Missing master SVG: ${SVG_REL}`)
    return
  }
  const svg = fs.readFileSync(svgPath, 'utf8')
  assert(/<svg\b[^>]*viewBox="0 0 1024 1024"/i.test(svg), `${SVG_REL} must have viewBox="0 0 1024 1024"`)
  assert(/<svg\b[^>]*width="1024"/i.test(svg) && /<svg\b[^>]*height="1024"/i.test(svg), `${SVG_REL} must declare 1024x1024 dimensions`)
  const upper = svg.toUpperCase()
  for (const hex of REQUIRED_COLORS) {
    assert(upper.includes(hex), `${SVG_REL} must include brand color ${hex}`)
  }
  for (const id of REQUIRED_GROUP_IDS) {
    assert(new RegExp(`<g\\b[^>]*id="${id}"`).test(svg), `${SVG_REL} must include <g id="${id}">`)
  }
  assert(!/<text\b/i.test(svg), `${SVG_REL} must not contain text elements`)
  assert(!/<image\b/i.test(svg), `${SVG_REL} must not embed raster images`)
  assert(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(svg), `${SVG_REL} must not contain emoji`)
}

function checkWindowsIcoAndPng() {
  const icoPath = path.join(REPO_ROOT, 'desktop', 'resources', 'icon.ico')
  const pngPath = path.join(REPO_ROOT, 'desktop', 'resources', 'icon.png')

  if (!fs.existsSync(icoPath)) {
    errors.push('Missing desktop/resources/icon.ico')
  } else {
    const ico = fs.readFileSync(icoPath)
    if (ico.length < 22) {
      errors.push('icon.ico is too small')
    } else {
      const reserved = ico.readUInt16LE(0)
      const type = ico.readUInt16LE(2)
      const count = ico.readUInt16LE(4)
      assert(reserved === 0 && type === 1, `icon.ico invalid header (reserved=${reserved}, type=${type})`)
      assert(count === EXPECTED_ICO_SIZES.length, `icon.ico expected ${EXPECTED_ICO_SIZES.length} sizes, found ${count}`)

      const foundSizes = []
      for (let idx = 0; idx < count; idx += 1) {
        const off = 6 + idx * 16
        if (off + 16 > ico.length) {
          errors.push(`icon.ico directory entry #${idx} is truncated`)
          break
        }
        const w = ico[off] === 0 ? 256 : ico[off]
        const h = ico[off + 1] === 0 ? 256 : ico[off + 1]
        const byteSize = ico.readUInt32LE(off + 8)
        const imgOffset = ico.readUInt32LE(off + 12)
        assert(w === h, `icon.ico entry #${idx} is non-square (${w}x${h})`)
        assert(imgOffset + byteSize <= ico.length, `icon.ico[${w}px] image data extends past EOF`)
        foundSizes.push(w)
        const hdr = parsePngHeader(ico.subarray(imgOffset, imgOffset + byteSize), `icon.ico[${w}px]`)
        if (hdr) {
          assert(hdr.width === w && hdr.height === h, `icon.ico[${w}px] PNG IHDR mismatch (${hdr.width}x${hdr.height})`)
          assert(hdr.colorType === 6 && hdr.bitDepth === 8, `icon.ico[${w}px] PNG must be 8-bit RGBA`)
        }
      }
      const sorted = [...foundSizes].sort((a, b) => a - b)
      assert(
        JSON.stringify(sorted) === JSON.stringify(EXPECTED_ICO_SIZES),
        `icon.ico sizes mismatch: expected [${EXPECTED_ICO_SIZES.join(',')}], got [${sorted.join(',')}]`
      )
    }
  }

  if (!fs.existsSync(pngPath)) {
    errors.push('Missing desktop/resources/icon.png')
  } else {
    const hdr = parsePngHeader(fs.readFileSync(pngPath), 'desktop/resources/icon.png')
    if (hdr) {
      assert(hdr.width === 512 && hdr.height === 512, `icon.png expected 512x512, got ${hdr.width}x${hdr.height}`)
      assert(hdr.colorType === 6 && hdr.bitDepth === 8, 'icon.png must be 8-bit RGBA')
    }
  }
}

checkSvgMaster()
checkWindowsIcoAndPng()

if (errors.length > 0) {
  console.error(`[verify-icons] FAILED (${errors.length} error(s)):`)
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

console.log(
  `[verify-icons] PASS: 1024px SVG master (${REQUIRED_GROUP_IDS.join(', ')}), 9-size Windows ICO (${EXPECTED_ICO_SIZES.join(',')}) and 512px RGBA PNG verified.`
)
