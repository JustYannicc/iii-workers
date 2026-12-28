import { test } from '@playwright/test'
// Tab through the chat list 90 times; when a Tab doesn't come back within 5 s, says where, and whether the page still answers.
const soon = <T,>(p: Promise<T>, ms = 5000) => Promise.race([p.then((v) => v as T | 'HUNG'), new Promise<'HUNG'>((r) => setTimeout(() => r('HUNG'), ms))])
for (let round = 0; round < 40; round++)
  test(`tab ${round}`, async ({ page }) => {
    const errors: string[] = []; page.on('crash', () => errors.push('CRASH')); page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)))
    await page.goto('/transcript-stress.html?sidebar=300')
    await page.locator('[aria-label="open Chat 0 about something long enough to fade"]').first().focus()
    const at = () => page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.getAttribute('aria-label')?.slice(0, 40)}`)
    const t0 = Date.now(); let last = ''; let worst = 0
    for (let step = 0; step < 90; step++) {
      const t = Date.now()
      if ((await soon(page.keyboard.press('Tab').then(() => 1))) === 'HUNG') {
        console.log(`HUNG round ${round} step ${step} after ${last}; page answers: ${await soon(at().catch((e) => `no, ${e.message.slice(0, 60)}`))}; ${errors.join('|')}`)
        return
      }
      worst = Math.max(worst, Date.now() - t); if (step % 5 === 0) last = String(await soon(at()))
    }
    console.log(`fine round ${round} ${Date.now() - t0} ms, slowest Tab ${worst} ms, ends on ${await at()}`)
  })
