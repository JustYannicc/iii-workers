import { test } from '@playwright/test'
// Processor time of all of Chromium's processes while the marks run, 6 s each, everything twice in turns.
const cases = ['', 'dots=1', 'dots=10', 'dots=30', 'dots=30&dark=1', 'dots=30&css=still']
const which = process.env.WHICH ?? ''
test('cost', async ({ browser }) => {
  test.setTimeout(400_000)
  const cdp = await browser.newBrowserCDPSession(); const got: Record<string, string[]> = {}
  const cpu = async () => { const { processInfo } = await cdp.send('SystemInfo.getProcessInfo'); const s: Record<string, number> = {}; for (const p of processInfo) s[p.type] = (s[p.type] ?? 0) + p.cpuTime; return s }
  for (let round = 0; round < 1; round++) for (const c of round ? [...cases].reverse() : cases) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); await page.goto(`/zz-marks.html?${c}`)
    await page.locator('#root > div').waitFor(); await page.waitForTimeout(1500)
    const running = await page.evaluate(() => document.getAnimations().length); const a = await cpu(); const t = Date.now(); await page.waitForTimeout(6000); const b = await cpu(); const s = (Date.now() - t) / 1000
    const part = (k: string) => ((((b[k] ?? 0) - (a[k] ?? 0)) / s) * 100).toFixed(1)
    ;(got[c] ??= []).push(`${(Object.keys(b).reduce((x, k) => x + (b[k] - (a[k] ?? 0)), 0) / s * 100).toFixed(1)}% (page ${part('renderer')}, gpu ${part('GPU')}; ${running} animations)`)
    if (round === 0 && c) {
      const own = await page.context().newCDPSession(page); let layers = 0; own.on('LayerTree.layerTreeDidChange', (e) => { layers = Math.max(layers, e.layers?.length ?? 0) }); await own.send('LayerTree.enable'); await page.waitForTimeout(500)
      got[c].push(`[${layers} layers]`)
    }
    await page.close()
  }
  for (const c of cases) console.log(`COST ${which} ${(c || 'nothing').padEnd(28)} ${got[c].join('   ')}`)
})
test('look', async ({ browser }) => {
  for (const dark of ['', '&dark=1']) for (const c of ['dots=3']) {
    const page = await browser.newPage({ viewport: { width: 180, height: 96 }, deviceScaleFactor: 5 }); await page.goto(`/zz-marks.html?${c}${dark}`); await page.locator('#root > div').waitFor(); await page.waitForTimeout(600)
    for (const t of [0, 250, 500, 750]) {
      await page.evaluate((at) => { for (const a of document.getAnimations()) { a.pause(); const { delay = 0 } = a.effect!.getComputedTiming(); a.currentTime = 5000 + at + Number(delay) * 0 } }, t); await page.waitForTimeout(80)
      await page.screenshot({ path: `/tmp/pictures/${which}${dark ? '-dark' : ''}-${t}.png` })
    }
    await page.close()
  }
})
