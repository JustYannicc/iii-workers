import { expect, test } from '@playwright/test'
const which = process.env.WHICH as string
const TEXT = 'Three ways to press it, and what each costs:\n\n| Key | What it does |\n| --- | --- |\n| <kbd>Esc</kbd> | stops the answer<br>and keeps what is there |\n| <kbd>⌘</kbd> <kbd>K</kbd> | opens the palette |\n\nThe lake holds 10<sup>9</sup> litres of H<sub>2</sub>O, and <mark>that is the part to check</mark>.\n\n<details>\n<summary><b>The full log</b></summary>\n\n- fetched 12 files\n- `src/app.ts` changed\n\n```sh\npnpm test\n```\n\n</details>\n\nA tag we do not draw stays as it is: <blink>hello</blink>'
const say = (content: string, more = {}) => [{ id: 'u', role: 'user', content: 'How do I stop it?', createdAt: 1 }, { id: 'e:0', role: 'assistant', content, stopReason: 'end', createdAt: 1, ...more }]
for (const [at, theme, width] of [['light', 'light', 760], ['dark', 'dark', 760], ['phone', 'light', 390]] as const) test(at, async ({ page }) => {
  await page.setViewportSize({ width, height: 860 }); await page.goto(`/zz-look.html?theme=${theme}`); await page.waitForFunction(() => (window as any).__show); await page.evaluate((m) => (window as any).__show('a', m), say(TEXT)); await expect(page.locator('[data-streaming]')).toHaveCount(0, { timeout: 30000 }); await expect(page.getByText('A tag we do not draw')).toBeVisible(); await page.waitForTimeout(300)
  await page.screenshot({ path: `/tmp/pictures/${which}-${at}.png` }); if (which === 'before') return
  const log = page.getByText('fetched 12 files'); await expect(log).toBeHidden(); await page.getByText('The full log').click(); await expect(log).toBeVisible(); await page.waitForTimeout(300); await page.screenshot({ path: `/tmp/pictures/after-${at}-open.png` })
  await page.getByText('The full log').focus().catch(() => {}); await page.locator('summary').press('Enter'); await expect(log).toBeHidden(); await expect(page.locator('blink')).toHaveCount(0)
})
test('while it is written', async ({ page }) => {
  if (which === 'before') return; await page.goto('/zz-look.html'); await page.waitForFunction(() => (window as any).__show)
  const part = '<details>\n<summary>Log</summary>\n\nfirst line'; await page.evaluate((m) => (window as any).__show('a', m), say(part, { streaming: true })); await expect(page.getByText('first line')).toBeVisible()
  await page.evaluate((m) => (window as any).__show('a', m), say(`${part}\n\n</details>\n\nDone.`, { streaming: true })); await expect(page.getByText('Done.')).toBeVisible(); await expect(page.getByText('first line')).toBeHidden()
  await page.locator('summary').click(); await expect(page.getByText('first line')).toBeVisible(); await page.evaluate((m) => (window as any).__show('a', m), say(`${part}\n\n</details>\n\nDone. And more words after it.`, { streaming: true })); await expect(page.getByText('And more words after it.')).toBeVisible(); await expect(page.getByText('first line')).toBeVisible()
})
