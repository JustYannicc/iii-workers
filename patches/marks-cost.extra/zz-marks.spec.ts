import { test } from '@playwright/test'
// Processor time of all of Chromium's processes while the marks run, 6 s each, everything twice in turns.
const cases = ['', 'dots=1', 'dots=10', 'dots=30', 'dots=30&css=opacity', 'dots=30&css=steps', 'dots=30&css=still', 'dots=30&dark=1', 'dots=30&dark=1&css=opacity', 'text=1', 'text=3', 'text=3&css=textsteps']
test('cost', async ({ browser }) => {
  test.setTimeout(400_000)
  const cdp = await browser.newBrowserCDPSession(); const got: Record<string, string[]> = {}
  const cpu = async () => { const { processInfo } = await cdp.send('SystemInfo.getProcessInfo'); const s: Record<string, number> = {}; for (const p of processInfo) s[p.type] = (s[p.type] ?? 0) + p.cpuTime; return s }
  for (let round = 0; round < 2; round++) for (const c of round ? [...cases].reverse() : cases) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); await page.goto(`/zz-marks.html?${c}`)
    await page.locator('#root > div').waitFor(); await page.waitForTimeout(1500)
    const running = await page.evaluate(() => document.getAnimations().length); const a = await cpu(); const t = Date.now(); await page.waitForTimeout(6000); const b = await cpu(); const s = (Date.now() - t) / 1000
    const part = (k: string) => ((((b[k] ?? 0) - (a[k] ?? 0)) / s) * 100).toFixed(1)
    ;(got[c] ??= []).push(`${(Object.keys(b).reduce((x, k) => x + (b[k] - (a[k] ?? 0)), 0) / s * 100).toFixed(1)}% (page ${part('renderer')}, gpu ${part('GPU')}; ${running} animations)`)
    if (round === 0 && c === 'dots=10') await page.screenshot({ path: '/tmp/pictures/marks.png' })
    await page.close()
  }
  for (const c of cases) console.log(`COST ${(c || 'nothing').padEnd(28)} ${got[c].join('   ')}`)
})
