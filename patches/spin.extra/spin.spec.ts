import { test } from '@playwright/test'
// Processor time of all of Chromium's processes while calls run, per variant, twice in turns, at a normal and a sharp screen.
const SPAN = '[data-activity-status-layer=running] svg{animation:none!important} [data-status=running] [data-activity-status-layer=running]{animation:spin 1s linear infinite}'
const css: Record<string, string> = { today: '', 'span turns': SPAN, 'no text sweep': '.function-call-shimmer{animation:none!important}', 'span turns, no sweep': `${SPAN} .function-call-shimmer{animation:none!important}`, 'nothing moves': '*{animation:none!important}' }
const call = (n: number) => ({ id: `e_${n}:1`, role: 'function-call', functionCallId: `c${n}`, functionId: 'shell::run', description: `run ${n}`, input: { command: `sleep ${n}` }, running: true, createdAt: 1 })
test('cost', async ({ browser }) => {
  test.setTimeout(500_000); const cdp = await browser.newBrowserCDPSession(); const got: Record<string, string[]> = {}
  const cpu = async () => { const { processInfo } = await cdp.send('SystemInfo.getProcessInfo'); const s: Record<string, number> = {}; for (const p of processInfo) s[p.type] = (s[p.type] ?? 0) + p.cpuTime; return s }
  for (const round of [0, 1]) for (const calls of [1, 5]) for (const scale of [1, 2]) for (const v of round ? Object.keys(css).reverse() : Object.keys(css)) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: scale }); await page.goto('/zz-look.html'); await page.waitForFunction(() => (window as any).__show)
    await page.evaluate((m) => (window as any).__show('a', m, { turnVisualPhase: 'calling' }), [{ id: 'u', role: 'user', content: 'Go', createdAt: 1 }, ...Array.from({ length: calls }, (_, i) => call(i))]); await page.addStyleTag({ content: css[v] || ' ' }); await page.waitForTimeout(1200)
    const moving = await page.evaluate(() => document.getAnimations().map((a) => `${(a as CSSAnimation).animationName}@${((a.effect as KeyframeEffect).target as Element).tagName}`).join(',')); const p = await page.context().newCDPSession(page); await p.send('Performance.enable'); const m = async () => Object.fromEntries((await p.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
    const a = await cpu(); const ma = await m(); const t = Date.now(); await page.waitForTimeout(4000); const b = await cpu(); const mb = await m(); const s = (Date.now() - t) / 1000
    const part = (k?: string) => (Object.keys(b).filter((x) => !k || x === k).reduce((x, y) => x + (b[y] - (a[y] ?? 0)), 0) / s * 100).toFixed(1)
    ;(got[`${calls} running, x${scale}, ${v}`] ??= []).push(`${part()}% (page ${part('renderer')}, gpu ${part('GPU')}, restyles ${((mb.RecalcStyleCount - ma.RecalcStyleCount) / s).toFixed(0)}/s)${round ? '' : ` [${moving}]`}`); await page.close()
  }
  for (const [k, v] of Object.entries(got)) console.log(`COST ${k.padEnd(40)} ${v.join('   ')}`)
})
