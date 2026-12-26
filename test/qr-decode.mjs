/**
 * Validate the actual SVG the Host hands the browser: decode the data URL,
 * parse its module squares back out of the SVG path, rasterize them, and let
 * an independent decoder (jsQR) read the payload.
 *
 *   node test/qr-decode.mjs
 *
 * Offline: needs the jsqr devDependency.
 */
import { createRequire } from 'node:module'
import { qrDataUrl, renderQrSvg } from '../src/device-login.js'

const require = createRequire(import.meta.url)
const jsQR = require('jsqr')

const url = 'https://account.minimax.cn/oauth-authorize?user_code=HH6H-E6QS'
const svg = renderQrSvg(url)
const dataUrl = qrDataUrl(url)

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failures++
}

const prefix = 'data:image/svg+xml;base64,'
check(dataUrl.startsWith(prefix), 'qrDataUrl is a base64 SVG data URL')
const decoded = Buffer.from(dataUrl.slice(prefix.length), 'base64').toString('utf8')
check(decoded === svg, 'data URL decodes to the generated SVG')
check(svg.includes('fill="white"'), 'SVG carries an opaque white background (dark-theme scan safety)')
check(svg.startsWith('<svg'), 'SVG root element present')
check(Buffer.byteLength(svg) < 100 * 1024, 'SVG stays small', `${Buffer.byteLength(svg)} bytes`)

// viewBox -> module grid. createSvgTag places square cells of cellSize px;
// infer the grid from the squares themselves so the margin stays free.
const view = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)
check(view !== null, 'viewBox parsed')
const size = Number(view[1])
const cellSize = 6

const squares = []
for (const match of svg.matchAll(/M(\d+),(\d+)l(\d+),0 0,(\d+) -(\d+),0 0,-(\d+)z/g)) {
  const [x, y, w, h] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]
  if (w !== cellSize || h !== cellSize) continue
  squares.push([x, y])
}
check(squares.length > 20, 'module squares parsed from the SVG path', `${squares.length} squares`)
const minX = Math.min(...squares.map(([x]) => x))
const minY = Math.min(...squares.map(([, y]) => y))
const maxX = Math.max(...squares.map(([x]) => x))
const maxY = Math.max(...squares.map(([, y]) => y))
const modules = Math.max((maxX - minX) / cellSize, (maxY - minY) / cellSize) + 1
check(Number.isInteger(modules) && modules >= 21, 'module count derived', `modules=${modules}`)
check(minX >= cellSize * 4 && minY >= cellSize * 4, 'at least a 4-module quiet zone', `margin=${minX}px`)
check(size >= modules * cellSize + cellSize * 8, 'viewBox covers the quiet zone', `size=${size}`)

const dark = Array.from({ length: modules }, () => new Array(modules).fill(false))
for (const [x, y] of squares) {
  const col = (x - minX) / cellSize
  const row = (y - minY) / cellSize
  if (row >= 0 && row < modules && col >= 0 && col < modules) dark[row][col] = true
}
const darkCount = dark.flat().filter(Boolean).length
check(darkCount === squares.length, 'every parsed square mapped to the grid', `${darkCount} dark modules`)

// Rasterize with a 4-module quiet zone, 8 px per module.
const scale = 8
const quiet = 4
const pixels = (modules + quiet * 2) * scale
const rgba = new Uint8ClampedArray(pixels * pixels * 4).fill(255)
for (let row = 0; row < modules; row++) {
  for (let col = 0; col < modules; col++) {
    if (!dark[row][col]) continue
    const x0 = (col + quiet) * scale
    const y0 = (row + quiet) * scale
    for (let y = y0; y < y0 + scale; y++) {
      for (let x = x0; x < x0 + scale; x++) {
        const at = (y * pixels + x) * 4
        rgba[at] = 0
        rgba[at + 1] = 0
        rgba[at + 2] = 0
      }
    }
  }
}
const result = jsQR(rgba, pixels, pixels)
check(result !== null, 'jsQR decoded the rasterized SVG')
check(result?.data === url, 'decoded payload equals verification_uri_complete', result?.data ?? '')

console.log(failures === 0 ? '\nQR CHECKS PASSED' : `\n${failures} QR CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
