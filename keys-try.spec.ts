import { devices, expect, test } from '@playwright/test'
import { buildFixture, type FixtureFiles, serveFixture } from './keys-try-fixture-page'

const { defaultBrowserType: _b, ...phone } = devices['iPhone 14']
test.use({ ...phone, video: 'off' })
test.describe.configure({ mode: 'default' })
let files: FixtureFiles
test.beforeAll(async () => { test.setTimeout(80_000); files = await buildFixture('keys-try') })

test('the keys on a phone', async ({ page }) => {
  const pics = process.env.TRY_PICS as string
  page.on('pageerror', (e) => console.log('PAGE', String(e).slice(0, 300)))
  // Stands in for the iPhone's keyboard: it covers the page and makes nothing smaller.
  await page.addInitScript(() => {
    const real = window.visualViewport as VisualViewport
    let cover = 0
    Object.defineProperty(real, 'height', { configurable: true, get: () => document.documentElement.clientHeight - cover })
    Object.assign(window, { keyboard: (px: number) => { cover = px; real.dispatchEvent(new Event('resize')) } })
  })
  await serveFixture(page, 'http://ade.test', files)
  await page.goto('http://ade.test/')
  const sent = () => page.evaluate(() => (window as any).sent.splice(0) as string[])
  const grid = () => page.evaluate(() => (window as any).grid as number[])
  const bar = page.getByRole('toolbar', { name: 'Terminal keys' })
  await expect(page.locator('pre.sr-only').first()).toContainText('passed', { timeout: 15_000 })
  await expect(bar).toHaveCount(0)
  const before = await grid()
  await page.locator('[data-terminal]').tap({ position: { x: 100, y: 200 } })
  await expect(bar).toBeVisible()
  await page.evaluate(() => (window as any).keyboard(300))
  await page.waitForTimeout(400)
  const box = (await bar.boundingBox())!
  const height = page.viewportSize()!.height
  console.log('GOT grid', before, '->', await grid(), 'bar', Math.round(box.y), '-', Math.round(box.y + box.height), 'keyboard from', (await page.evaluate(() => document.documentElement.clientHeight)) - 300, 'screen', height)
  await page.screenshot({ path: `${pics}/1-keys.png` })
  await sent()
  for (const name of ['Escape', 'Tab', 'Interrupt', 'Up']) await page.getByRole('button', { name, exact: true }).tap()
  expect(await sent()).toEqual(['\x1b', '\t', '\x03', '\x1b[A'])
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')
  await page.getByRole('button', { name: 'Control', exact: true }).tap()
  await page.screenshot({ path: `${pics}/2-ctrl.png` })
  await page.keyboard.insertText('r')
  await page.keyboard.insertText('r')
  expect(await sent()).toEqual(['\x12', 'r'])
  // A keyboard that holds a word back until it is finished.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'build', selectionStart: 5, selectionEnd: 5 })
  expect(await sent()).toEqual([])
  await page.getByRole('button', { name: 'Slash', exact: true }).tap()
  await page.waitForTimeout(300)
  const word = await sent()
  console.log('GOT word', JSON.stringify(word), await page.evaluate(() => document.activeElement?.tagName))
  expect(word.join('')).toBe('build/')
  await expect(bar).toBeVisible()
  await page.keyboard.insertText('x')
  expect(await sent()).toEqual(['x'])
  // A program that wants the arrows another way.
  await page.evaluate(() => (window as any).term.write('\x1b[?1h'))
  await page.getByRole('button', { name: 'Down', exact: true }).tap()
  expect(await sent()).toEqual(['\x1bOB'])
  await page.getByRole('button', { name: 'Dash', exact: true }).tap()
  expect(await sent()).toEqual(['-'])
  await page.screenshot({ path: `${pics}/3-end.png` })
  await page.evaluate(() => { (window as any).keyboard(0); (document.activeElement as HTMLElement).blur() })
  await expect(bar).toHaveCount(0)
  await page.waitForTimeout(400)
  expect(await grid()).toEqual(before)
  await page.screenshot({ path: `${pics}/4-after.png` })
})

test('the held-back word in the xterm fallback', async ({ page }) => {
  await serveFixture(page, 'http://ade.test', files)
  await page.route('**/*.wasm', (route) => route.fulfill({ status: 404 }))
  await page.goto('http://ade.test/')
  await expect(page.locator('.xterm')).toBeVisible({ timeout: 15_000 })
  const sent = () => page.evaluate(() => (window as any).sent.splice(0) as string[])
  await page.locator('[data-terminal]').tap({ position: { x: 100, y: 200 } })
  await page.evaluate(() => (window as any).term.focus())
  await expect(page.getByRole('toolbar', { name: 'Terminal keys' })).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'build', selectionStart: 5, selectionEnd: 5 })
  await page.getByRole('button', { name: 'Slash', exact: true }).tap()
  await page.waitForTimeout(300)
  const word = await sent()
  console.log('GOT fallback', JSON.stringify(word))
  expect(word.join('')).toBe('build/')
})
