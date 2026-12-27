import { test } from '@playwright/test'
// The frames of "the viewport stays covered scrolling both ways", and why the worst one is empty.
for (let round = 0; round < 8; round++)
  test(`cover ${round}`, async ({ page }) => {
    await page.goto('/transcript-stress.html?turns=200')
    await page.waitForTimeout(1500)
    await page.hover('[data-message-list]')
    await page.evaluate(() => {
      const list = document.querySelector('[data-message-list]') as HTMLElement
      const frames: Record<string, number>[] = []
      let last = performance.now()
      let wheels = 0
      let scrolls = 0
      list.addEventListener('wheel', () => wheels++, { capture: true, passive: true })
      list.addEventListener('scroll', () => scrolls++, { passive: true })
      const tick = (now: number) => {
        const box = list.getBoundingClientRect()
        let covered = 0
        let first = Number.POSITIVE_INFINITY
        let end = Number.NEGATIVE_INFINITY
        const rows = list.querySelectorAll('.chat-message-stack > [data-message-row]')
        for (const row of rows) {
          const r = row.getBoundingClientRect()
          covered += Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top))
          first = Math.min(first, r.top - box.top)
          end = Math.max(end, r.bottom - box.top)
        }
        frames.push({ cover: Math.round((covered / box.height) * 100) / 100, ms: Math.round(now - last), top: Math.round(list.scrollTop), height: list.scrollHeight, rows: rows.length, first: Math.round(first), end: Math.round(end), wheels, scrolls })
        last = now
        wheels = scrolls = 0
        if (!(window as never as { stop?: boolean }).stop) requestAnimationFrame(tick)
      }
      ;(window as never as { frames: unknown }).frames = frames
      requestAnimationFrame(tick)
    })
    for (const by of [-400, 400])
      for (let step = 0; step < 40; step++) {
        await page.mouse.wheel(0, by)
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))))
      }
    const frames = (await page.evaluate(() => {
      ;(window as never as { stop: boolean }).stop = true
      return (window as never as { frames: unknown }).frames
    })) as { cover: number; ms: number }[]
    const at = frames.reduce((low, f, i) => (f.cover < frames[low].cover ? i : low), 0)
    console.log(`${process.env.WHAT} ${round}: worst ${frames[at].cover} of ${frames.length} frames, longest ${Math.max(...frames.map((f) => f.ms))} ms, under 0.5: ${frames.filter((f) => f.cover < 0.5).length}`)
    if (frames[at].cover < 0.5) for (const f of frames.slice(Math.max(0, at - 2), at + 3)) console.log('   ', JSON.stringify(f))
  })
