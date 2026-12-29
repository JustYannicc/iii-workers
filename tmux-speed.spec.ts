import { expect, test } from '@playwright/test'
import { buildFixture, type FixtureFiles, serveFixture } from './tmux-speed-fixture-page'
test.use({
  viewport: { width: 1280, height: 800 }, video: 'off', trace: 'off',
  // The full Chromium with the Mac's own graphics; the small one draws in software.
  ...(process.env.TRY_GPU ? { channel: 'chromium', launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } } : {}),
})
let files: FixtureFiles
test.beforeAll(async () => { test.setTimeout(80_000); files = await buildFixture('tmux-speed') })
const rounds = Number(process.env.ROUNDS ?? 1)
/** Where the time of one stretch goes: functions by their own time, and the browser's own work. */
async function profile(cdp: any, page: any, name: string, run: () => Promise<unknown>) {
  const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m: any) => [m.name, m.value]))
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
  const before = await metric()
  await cdp.send('Profiler.start'); await run(); const { profile: p } = await cdp.send('Profiler.stop')
  const after = await metric()
  const own = new Map<string, number>()
  const byId = new Map(p.nodes.map((n: any) => [n.id, n]))
  p.samples.forEach((id: number, i: number) => {
    const f = (byId.get(id) as any).callFrame
    const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber}`
    own.set(key, (own.get(key) ?? 0) + (p.timeDeltas[i] ?? 0) / 1000)
  })
  const top = [...own].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, ms]) => `${Math.round(ms)}ms ${k}`)
  const ms = (k: string) => Math.round((after[k] - before[k]) * 1000)
  console.log('PROFILE', name, JSON.stringify({ task: ms('TaskDuration'), script: ms('ScriptDuration'), layout: ms('LayoutDuration'), style: ms('RecalcStyleDuration'), layouts: after.LayoutCount - before.LayoutCount }))
  for (const line of top) console.log('PROFILE  ', line)
}
test('tmux: its xterm with WebGL, plain xterm, the shared terminal', async ({ page, browser }) => {
  test.setTimeout(600_000)
  await serveFixture(page, 'http://ade.test', files)
  page.on('pageerror', (e) => console.log('PAGE', String(e).slice(0, 300)))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')!.value * 1000
  console.log('ROW', browser.version(), 'renderer', await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); const e = gl?.getExtension('WEBGL_debug_renderer_info'); return gl && e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'no webgl2' }))
  for (let round = 0; round < rounds; round++) {
    // Another order each round, so that no one always goes first.
    const kinds = ['webgl', 'shared', 'dom']
    for (const kind of [...kinds.slice(round % 3), ...kinds.slice(0, round % 3)]) {
      await page.goto(`http://ade.test/?kind=${kind}`)
      await expect.poll(() => page.evaluate(() => (window as any).ready), { timeout: 15_000 }).toBe(true)
      await page.waitForTimeout(300)
      await page.evaluate(() => (window as any).repaint(30))
      const row: Record<string, unknown> = { round, kind, grid: await page.evaluate(() => (window as any).grid) }
      for (const [name, call, n] of [['repaint', 'repaint', 300], ['log', 'log', 8], ['echo', 'echo', 60]] as const) {
        const before = await busy()
        const ms = await page.evaluate(([c, count]) => (window as any)[c](count), [call, n] as const)
        row[`${name} ms`] = Math.round(ms * 10) / 10
        row[`${name} busy`] = Math.round((await busy()) - before)
      }
      row.lost = await page.evaluate(() => (window as any).lost ?? false)
      if (round === 0) await profile(cdp, page, String(kind), () => page.evaluate(() => (window as any).repaint(200)))
      if (round === 0 && process.env.TRY_PICS) await page.screenshot({ path: `${process.env.TRY_PICS}/${kind}.png` })
      console.log('ROW', JSON.stringify(row))
    }
  }
})
