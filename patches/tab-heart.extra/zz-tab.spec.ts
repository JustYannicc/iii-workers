import { createServer } from 'node:http'
import { test } from '@playwright/test'
// When Tab gets stuck: is the page itself still running? It says so every 250 ms to a server of ours, past the test browser's own channel.
const soon = <T,>(p: Promise<T>, ms = 5000) => Promise.race([p.then((v) => v as T | 'HUNG', () => 'HUNG' as const), new Promise<'HUNG'>((r) => setTimeout(() => r('HUNG'), ms))])
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
for (let round = 0; round < 60; round++)
  test(`tab ${round}`, async ({ page }) => {
    const beats: { at: number; what: string }[] = []
    const server = createServer((req, res) => { beats.push({ at: Date.now(), what: decodeURIComponent(req.url ?? '') }); res.setHeader('access-control-allow-origin', '*'); res.end() })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    await page.addInitScript((to) => {
      const n = { timer: 0, frame: 0, resize: 0, scroll: 0, focus: 0, key: 0 }
      const say = (why: string) => { void fetch(`http://127.0.0.1:${to}/${why}?${encodeURIComponent(JSON.stringify(n))}`, { mode: 'no-cors', keepalive: true }).catch(() => {}) }
      setInterval(() => { n.timer++; say('timer') }, 250)
      const frame = () => { n.frame++; requestAnimationFrame(frame) }; requestAnimationFrame(frame)
      const Own = window.ResizeObserver
      window.ResizeObserver = class extends Own { constructor(cb: ResizeObserverCallback) { super((e, o) => { if (++n.resize % 2000 === 0) say('resize'); cb(e, o) }) } }
      addEventListener('scroll', () => { n.scroll++ }, true); addEventListener('focusin', () => { n.focus++ }, true)
      addEventListener('keydown', () => { n.key++; say('keydown') }, true)
    }, port)
    await page.goto('/transcript-stress.html?sidebar=300')
    await page.locator('[aria-label="open Chat 0 about something long enough to fade"]').first().focus()
    for (let step = 0; step < 90; step++) {
      if ((await soon(page.keyboard.press('Tab').then(() => 1))) !== 'HUNG') continue
      const stuck = Date.now(); const before = beats.at(-1)
      await wait(20_000)
      const since = beats.filter((b) => b.at > stuck)
      const back = await soon(page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? 'none'))
      console.log(`HUNG round ${round} step ${step}: ${since.length} beats in the 20 s after; last before ${stuck - (before?.at ?? 0)} ms earlier ${before?.what}; last now ${beats.at(-1)?.what}; answers then: ${back}; next Tab: ${await soon(page.keyboard.press('Tab').then(() => 'came back'))}`)
      break
    }
    if (round === 0) console.log(`beats of a round: ${beats.length}, ${beats.at(-1)?.what}`)
    server.close(); server.closeAllConnections()
  })
