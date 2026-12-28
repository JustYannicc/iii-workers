import { test } from '@playwright/test'
for (const reduce of [true, false]) test(`trace ${reduce}`, async ({ page }) => {
  if (reduce) await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/transcript-stress.html?turns=60')
  await page.waitForFunction(() => !document.querySelector('[data-transcript-opening]') && document.querySelector('[data-message-list]'))
  await page.waitForTimeout(700)
  const out = await page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>('[data-message-list]')!
    const stack = list.querySelector<HTMLElement>('.chat-message-stack')!
    const lines: string[] = []; const t0 = performance.now(); let frame = 0; let stop = false
    const drawn = () => { const at = [...stack.querySelectorAll<HTMLElement>(':scope > [data-index]')].map((e) => Number(e.dataset.index)); const runs: string[] = []; let from = at[0]; at.forEach((v, k) => { if (at[k + 1] !== v + 1) { runs.push(from + '-' + v); from = at[k + 1] } }); return runs.join(',') }
    const look = (what: string) => {
      const box = list.getBoundingClientRect(); let covered = 0, n = 0, first = '', last = ''
      for (const el of list.querySelectorAll<HTMLElement>('.chat-message-stack > [data-message-row]')) {
        n++; const r = el.getBoundingClientRect(); const c = Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top))
        if (c > 0) { covered += c; first ||= el.dataset.messageRow!; last = el.dataset.messageRow! }
      }
      lines.push(`${(performance.now() - t0).toFixed(1).padStart(7)} f${frame} ${what.padEnd(12)} cover ${(covered / box.height).toFixed(3)} top ${list.scrollTop} height ${list.scrollHeight} min ${stack.style.minHeight} rows ${n} drawn ${drawn()} sees ${first}..${last}`)
    }
    look('before')
    new ResizeObserver(() => look('resize')).observe(stack)
    const deep = document.createElement('div'); let at: HTMLElement = document.body
    for (let k = 0; k < 40; k++) { const d = document.createElement('div'); at.append(d); at = d }
    at.append(deep)
    list.addEventListener('scroll', () => look('scroll event'))
    new MutationObserver(() => look('dom changed')).observe(stack, { childList: true })
    const tick = () => { frame++; look('raf'); const ro = new ResizeObserver(() => { ro.disconnect(); look('PAINTED') }); ro.observe(deep); if (!stop) setTimeout(() => requestAnimationFrame(tick)) }
    requestAnimationFrame(tick)
    await new Promise((r) => setTimeout(r, 60))
    lines.push('--- append'); window.__transcript?.append(15)
    await new Promise((r) => setTimeout(r, 500)); stop = true
    return lines
  })
  console.log(out.slice(0, 70).join('\n'))
})
