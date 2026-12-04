import { createHash } from 'node:crypto'
import { type Browser, chromium } from '@playwright/test'
import encodeQR from 'qr'
import { afterAll, beforeAll, expect, test } from 'vite-plus/test'

import { scan } from './scan.js'

let browser: Browser
beforeAll(async () => {
  // Cold CI browser startup can exceed Vitest's default 10-second hook limit.
  // Let Playwright's launch deadline expire before the owning hook does.
  browser = await chromium.launch({ headless: true, timeout: 30_000 })
}, 40_000)
afterAll(async () => {
  await browser?.close()
})

// Long URIs can put finder-like patterns in the payload. These fixed seeds
// exercise those patterns at the fractional SVG scale used by the Wagmi fixture.
test.each(
  Array.from({ length: 64 }, (_, seed) =>
    [2, 4].map((border) => ({ seed, border })),
  ).flat(),
)(
  'decodes a rendered WalletConnect QR (seed $seed, border $border)',
  async ({ seed, border }) => {
    const hash = (label: string) =>
      createHash('sha256').update(`${label}-${seed}`).digest('hex')
    const value = `wc:${hash('topic')}@2?relay-protocol=irn&symKey=${hash('key')}&expiryTimestamp=2000000000`
    const svg = encodeQR(value, 'svg', { ecc: 'quartile', border })
    const page = await browser.newPage()
    try {
      await page.setContent(
        `<img width="320" height="320" src="data:image/svg+xml,${encodeURIComponent(svg)}" />`,
      )
      const target = page.locator('img')
      const bytes = await target.screenshot()
      await expect(scan({ screenshot: async () => bytes }, { timeout: 0 })).resolves.toBe(
        value,
      )
    } finally {
      await page.close()
    }
  },
)

test('decodes WalletConnect QRs rendered to <canvas> and inline <svg> DOM nodes', async () => {
  const hash = (label: string) =>
    createHash('sha256').update(`${label}-surface`).digest('hex')
  const value = `wc:${hash('topic')}@2?relay-protocol=irn&symKey=${hash('key')}&expiryTimestamp=2000000000`
  const matrix = encodeQR(value, 'raw', { ecc: 'quartile', border: 2 })
  const svgMarkup = encodeQR(value, 'svg', { ecc: 'quartile', border: 4 })
  const page = await browser.newPage({ deviceScaleFactor: 2 })
  try {
    await page.setContent(`
      <div style="display:flex;gap:24px;padding:16px;background:white">
        <canvas id="qr-canvas" style="width:237px;height:237px"></canvas>
        <div id="svg-wrap" style="width:241px;height:241px;padding:4px;background:white">
          ${svgMarkup.replace('<svg ', '<svg id="qr-svg" style="width:100%;height:100%" ')}
        </div>
      </div>
    `)
    await page.evaluate((raw) => {
      const canvas = document.getElementById('qr-canvas') as HTMLCanvasElement
      const scale = 6
      canvas.width = raw.length * scale
      canvas.height = raw.length * scale
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('2d context unavailable')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#000000'
      for (let y = 0; y < raw.length; y++) {
        for (let x = 0; x < raw.length; x++) {
          if (raw[y]?.[x]) ctx.fillRect(x * scale, y * scale, scale, scale)
        }
      }
    }, matrix)

    await expect(scan(page.locator('#qr-canvas'), { timeout: 5_000 })).resolves.toBe(
      value,
    )
    await expect(scan(page.locator('#qr-svg'), { timeout: 5_000 })).resolves.toBe(value)
  } finally {
    await page.close()
  }
})
