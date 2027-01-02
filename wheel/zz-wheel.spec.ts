/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test'
import { fixturePage } from './zz-fixture-page'
let answer: Awaited<ReturnType<typeof fixturePage>>
test.beforeAll(async () => { test.setTimeout(240_000); answer = await fixturePage('zz-wheel.fixture.tsx', 'light') })
const list = (page: Page) => page.getByTestId('list').evaluate((e) => e.scrollTop)
const turn = async (page: Page, times: number, pause: number) => {
  const at: number[] = []
  for (let i = 0; i < times; i++) { await page.mouse.wheel(0, 40); await page.waitForTimeout(pause); at.push(Math.round(await list(page))) }
  return at
}
async function open(page: Page, kind: string) {
  await page.route('**/*', answer); await page.goto('http://ade.test/')
  await page.waitForFunction(() => 'show' in window); await page.evaluate((k) => (window as any).show(k), kind)
}
for (const kind of ['tooltip', 'traces', 'preview', 'own'])
  for (const pause of [20, 250])
    test(`${kind} every ${pause} ms`, async ({ page }) => {
      await open(page, kind)
      await page.mouse.move(200, 200); const without = await turn(page, 6, pause)
      await open(page, kind)
      await (kind === 'preview' ? page.locator('.chat-prose-image-chip-trigger') : page.getByRole('button', { name: 'Open' })).hover()
      const hint = page.getByText(kind === 'preview' ? /^No preview for/ : 'Rename this chat')
      await expect(hint).toBeVisible({ timeout: 5000 }); await page.waitForTimeout(300)
      const box = (await hint.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + 8, { steps: 6 }); await page.waitForTimeout(200)
      const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.textContent?.slice(0, 20), [box.x + box.width / 2, box.y + 8])
      const over = await turn(page, 6, pause)
      const inner = kind === 'own' ? await page.getByTestId('inner').evaluate((e) => e.scrollTop).catch(() => 'closed') : ''
      console.log('WHEEL', process.env.WHICH, kind, pause, JSON.stringify({ pointerOn: under, without, over, stillOpen: await hint.isVisible(), inner }))
      // What a person expects, on every version.
      if (kind === 'own') { expect(inner).toBe(240); expect(await hint.isVisible()).toBe(true) }
      else expect(over.at(-1)).toBeGreaterThanOrEqual(160)
    })
