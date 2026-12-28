import { test } from '@playwright/test'
// Is the rule in the page, and does a new min-height count at once?
test('probe', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/transcript-stress.html?turns=60')
  await page.waitForFunction(() => !document.querySelector('[data-transcript-opening]') && document.querySelector('.chat-message-stack'))
  await page.waitForTimeout(700)
  console.log(JSON.stringify(await page.evaluate(async () => {
    const stack = document.querySelector<HTMLElement>('.chat-message-stack')!
    const spacer = stack.querySelector<HTMLElement>('[data-transcript-spacer]')
    const css = getComputedStyle(stack)
    const say = { property: css.transitionProperty, duration: css.transitionDuration, spacer: spacer && getComputedStyle(spacer).transitionProperty }
    const height = (px: number) => { stack.style.minHeight = `${px}px`; return [px, Number.parseFloat(css.minHeight), stack.offsetHeight] }
    const base = Math.ceil(stack.offsetHeight)
    const up = height(base + 700)
    await new Promise((r) => setTimeout(r, 100))
    const down = height(base)
    const next = await new Promise((r) => requestAnimationFrame(() => r([css.minHeight, stack.offsetHeight])))
    return { ...say, asked_computed_real: { up, down }, next }
  })))
})
