import { devices, expect, test } from '@playwright/test'
import { buildFixture, type FixtureFiles, serveFixture } from './keys-try-fixture-page'

const { defaultBrowserType: _b, ...phone } = devices['Pixel 7']
test.use({ ...phone, permissions: ['clipboard-read', 'clipboard-write'] })
let files: FixtureFiles
test.beforeAll(async () => { test.setTimeout(80_000); files = await buildFixture('keys-try') })

test('a finger marks and copies', async ({ page }) => {
  const pics = process.env.TRY_PICS as string
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)))
  await serveFixture(page, 'https://ade.test', files)
  await page.goto('https://ade.test/')
  await expect(page.locator('pre.sr-only').first()).toContainText('passed', { timeout: 15_000 })
  const cdp = await page.context().newCDPSession(page)
  const box = (await page.locator('[data-terminal] canvas').first().boundingBox())!
  const [cols, rows] = await page.evaluate(() => (window as any).grid as number[])
  const cell = { w: (box.width - 8) / cols, h: (box.height - 8) / rows }
  const at = (col: number, row: number) => ({ x: box.x + 4 + (col + 0.5) * cell.w, y: box.y + 4 + (row + 0.5) * cell.h })
  const touch = (type: string, point?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type: type as any, touchPoints: point ? [point] : [] })
  const show = (text: string) => page.evaluate((t) => (window as any).term.write(`\x1b[2J\x1b[3J\x1b[H${t}`), text)
  const mark = () => page.evaluate(() => (window as any).term.getSelection() as string)
  const clip = () => page.evaluate(() => navigator.clipboard.readText())
  const copy = page.getByRole('button', { name: 'Copy', exact: true })
  const hold = async (col: number, row: number) => { await touch('touchStart', at(col, row)); await page.waitForTimeout(650) }

  await expect(copy).toHaveCount(0)
  const address = `https://example.com/${'long/'.repeat(Math.ceil(cols / 5) + 2)}end`
  await show(`see this\r\n${address}\r\nand more words here\r\n`)
  await page.waitForTimeout(200)
  // An address over two lines, in one piece, and nothing opens.
  await hold(5, 1); await touch('touchEnd')
  expect(await mark()).toBe(address)
  await expect(copy).toBeVisible()
  await page.screenshot({ path: `${pics}/1-address.png` })
  const [button, screen] = [(await copy.boundingBox())!, page.viewportSize()!.height]
  expect(button.y).toBeGreaterThan(screen / 2)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
  await copy.tap()
  expect(await clip()).toBe(address)
  await expect(copy).toHaveCount(0)
  expect(await mark()).toBe('')
  console.log('OK address', address.length, 'cols', cols)
  // A word, and more as the finger goes sideways: the page must not take the touch.
  const words = 1 + Math.ceil(address.length / cols)
  await hold(1, words)
  expect(await mark()).toBe('and')
  for (let col = 2; col <= 10; col++) { await touch('touchMove', at(col, words)); await page.waitForTimeout(16) }
  expect(await mark()).toBe('and more words')
  await touch('touchEnd')
  expect(await mark()).toBe('and more words')
  await page.screenshot({ path: `${pics}/2-words.png` })
  // A tap takes the mark away and nothing else: no keyboard. The next one starts typing.
  await page.touchscreen.tap(at(3, 0).x, at(3, 0).y)
  expect(await mark()).toBe('')
  await expect(copy).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
  await page.touchscreen.tap(at(3, 0).x, at(3, 0).y)
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')
  console.log('OK words, tap')
  // In a program that follows the mouse: it marks, and the tap that ends it is not the program's.
  await page.evaluate(() => (window as any).term.write('\x1b[?1000h\x1b[?1006h'))
  await page.waitForTimeout(100)
  await page.evaluate(() => (window as any).sent.splice(0))
  await hold(1, words); await touch('touchEnd')
  expect(await mark()).toBe('and')
  await expect(copy).toBeVisible()
  await page.touchscreen.tap(at(3, 0).x, at(3, 0).y)
  expect(await mark()).toBe('')
  await expect(copy).toHaveCount(0)
  expect((await page.evaluate(() => (window as any).sent as string[])).filter((data) => data.includes('[<'))).toEqual([])
  await page.evaluate(() => (window as any).term.write('\x1b[?1000l\x1b[?1006l'))
  // A new start takes the button along.
  await hold(1, words); await touch('touchEnd')
  await expect(copy).toBeVisible()
  await page.evaluate(() => (window as any).term.reset())
  await expect(copy).toHaveCount(0)
  console.log('OK mouse program, reset')
  // Delete held down on a keyboard that repeats its key.
  await page.evaluate(() => (window as any).sent.splice(0))
  for (let i = 0; i < 5; i++) await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: '', windowsVirtualKeyCode: 8, autoRepeat: i > 0 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: '', windowsVirtualKeyCode: 8 })
  expect(await page.evaluate(() => (window as any).sent.join(''))).toBe('\x7f'.repeat(5))
  console.log('OK delete repeats')
  // A swipe scrolls as before, and marks nothing.
  await show(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\r\n'))
  await page.waitForTimeout(200)
  await touch('touchStart', at(3, 5))
  for (let row = 6; row < 14; row++) { await touch('touchMove', at(3, row)); await page.waitForTimeout(16) }
  await touch('touchEnd')
  expect(await page.evaluate(() => (window as any).term.isAtBottom())).toBe(false)
  expect(await mark()).toBe('')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  await hold(1, 4); await touch('touchEnd')
  await page.screenshot({ path: `${pics}/3-light.png` })
  expect(errors).toEqual([])
})
