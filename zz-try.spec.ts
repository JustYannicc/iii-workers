import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(300_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('a file link opens in a window over the chat', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('work/greet.txt', Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the greeting`).join('\n'))
  put('work/other.txt', 'the other file\n')
  // One colour per picture: 1x1 pixels, red first, then green twice as wide.
  const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  const picture = path.join(shop, 'work/chart.png')
  writeFileSync(picture, Buffer.from(RED, 'base64'))
  // The home folder of the user the IDE runs as.
  const home = path.join(path.dirname(shop), 'ada')
  mkdirSync(path.join(home, 'notes'), { recursive: true })
  writeFileSync(path.join(home, 'notes/plan.md'), 'water the pear tree\n')
  writeFileSync(path.join(home, 'notes/old.zip'), 'old')
  const archive = path.join(shop, 'work/shots.zip')
  // More than two pieces.
  writeFileSync(archive, Buffer.from(Array.from({ length: 2_600_000 }, (_, i) => (i * 31) % 251)))
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, env: { ...process.env, HOME: home }, stdio: ['ignore', log, log] })
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
    }
    await page.screenshot({ path: `${PICS}/${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
  }
  try {
    const session_id = stack.ready.session.id
    const call = async (id: string, payload: Record<string, unknown>) => {
      try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as Error).message ?? error) } }
    }
    for (let i = 0; i < 40; i++) {
      const got = await call('shell::exec', { command: 'pwd', args: [], cwd: shop })
      if (got.exit_code === 0) break
      if (i === 39) say('the shell never answered', got)
      await page.waitForTimeout(1_000)
    }
    say('folder', await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } }))
    const text = 'Look at [the greeting](work/greet.txt:12) and [the other](work/other.txt). My notes: `~/notes/plan.md`. The chart: `work/chart.png`. All of them: [the archive](work/shots.zip), and one from home: `~/notes/old.zip`.\n\n' + `![the senders](${picture})`
    say('reply', await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } }))
    await openSession(page, stack)
    const link = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const setting = (value: string) => page.evaluate((v) => { localStorage.setItem('iii-file-link-target', v); window.dispatchEvent(new Event('iii:file-link-target')) }, value)
    const over = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Open in panel' }) })
    const beside = page.locator('body').getByText('the other file')

    await step('1 as before it opens beside the chat', async () => {
      await link('the other').click()
      await expect(beside.first()).toBeVisible({ timeout: 30_000 })
      await expect(over).toHaveCount(0)
    })
    await step('2 with the setting it opens over the chat', async () => {
      await setting('window')
      await link('the greeting').click()
      await expect(over).toBeVisible({ timeout: 15_000 })
      await expect(over.getByText('line 12 of the greeting').first()).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(1_500)
    })
    await step('3 Escape closes it, focus is back, the panel is as it was', async () => {
      await over.getByRole('button', { name: 'Open in panel' }).focus()
      await page.keyboard.press('Escape')
      await expect(over).toHaveCount(0)
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('the greeting')
      await expect(beside.first()).toBeVisible()
      expect(await page.getByText('line 12 of the greeting').count()).toBe(0)
    })
    await step('4 Open in panel moves it beside the chat', async () => {
      await link('the greeting').click()
      await over.getByRole('button', { name: 'Open in panel' }).click()
      await expect(over).toHaveCount(0)
      await expect(page.getByText('line 12 of the greeting').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('5 in the dark, and the setting itself', async () => {
      await page.emulateMedia({ colorScheme: 'dark' })
      await link('the other').click()
      await expect(over).toBeVisible()
      await page.waitForTimeout(1_500)
      await page.screenshot({ path: `${PICS}/5-dark-window.png` })
      await page.keyboard.press('Escape')
    })
    await step('6 a double click keeps the window', async () => {
      await page.emulateMedia({ colorScheme: 'light' })
      await expect(over).toHaveCount(0)
      await link('the greeting').dblclick()
      await page.waitForTimeout(1_500)
      await expect(over).toBeVisible()
    })
    await step('7 no terminal in the window', async () => {
      const more = over.getByRole('button', { name: 'More actions' }).first()
      await more.click()
      await expect(page.getByRole('menu').first()).toBeVisible()
      const items = await page.getByRole('menuitem').allTextContents()
      say('menu', items)
      expect(items.length).toBeGreaterThan(0)
      expect(items.filter((item) => /terminal/i.test(item))).toEqual([])
      await page.screenshot({ path: `${PICS}/7-menu.png` })
      await page.keyboard.press('Escape')
      await expect(over).toBeVisible()
    })
    await step('8 Add to Chat goes to the chat', async () => {
      // Without a selection the editor's own Ctrl+L selects the line.
      await over.getByText('line 14 of the greeting').first().click({ clickCount: 3 })
      await expect(over.getByText('Add to Chat').first()).toBeVisible()
      await page.keyboard.press('Control+l')
      await expect(over).toHaveCount(0)
      await page.keyboard.type('what about this')
      const box = await page.evaluate(() => document.activeElement?.textContent)
      say('box', box)
      expect(box).toContain('greet.txt')
      expect(box).toContain('what about this')
    })
    await step('9 a file in the home folder', async () => {
      // Whatever step 8 left open.
      if (await over.count()) await over.getByRole('button', { name: 'Close' }).first().click()
      await setting('panel')
      await link('~/notes/plan.md').click()
      await expect(page.getByText('water the pear tree').first()).toBeVisible({ timeout: 30_000 })
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
    })
    await step('10 and in the window', async () => {
      await setting('window')
      await link('~/notes/plan.md').click()
      await expect(over.getByText('water the pear tree').first()).toBeVisible({ timeout: 30_000 })
    })
    await step('11 an open picture shows its new version', async () => {
      await page.keyboard.press('Escape')
      await expect(over).toHaveCount(0)
      await setting('panel')
      await link('work/chart.png').click()
      await page.getByRole('button', { name: 'Show in IDE' }).click()
      const image = page.locator('.shui-image-wrap img').first()
      await expect(image).toBeVisible({ timeout: 30_000 })
      expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)
      writeFileSync(picture, await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: 160 } }))
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 20_000 }).toBe(320)
    })
    await step('12 a file is downloaded from its tab', async () => {
      await page.getByRole('tab', { name: /chart\.png/ }).first().click({ button: 'right' })
      await page.screenshot({ path: `${PICS}/12-menu.png` })
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download' }).click()])
      expect(download.suggestedFilename()).toBe('chart.png')
      expect(readFileSync(await download.path())).toEqual(readFileSync(picture))
    })
    const menu = page.getByRole('menu')
    const saved = async (name: string, from: string) => {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), menu.getByRole('menuitem', { name: 'Download' }).click()])
      expect(download.suggestedFilename()).toBe(name)
      expect(readFileSync(await download.path()).equals(readFileSync(from))).toBe(true)
    }
    await step('13 a click on an archive opens its menu', async () => {
      await link('the archive').click()
      await expect(menu).toBeVisible()
      say('menu', await menu.getByRole('menuitem').allTextContents())
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/13-archive-menu.png` })
      await saved('shots.zip', archive)
      await expect(page.getByText(/^Downloading/)).toHaveCount(0)
    })
    await step('14 one from the home folder', async () => {
      await link('~/notes/old.zip').click()
      await saved('old.zip', path.join(home, 'notes/old.zip'))
    })
    await step('15 a right click on a file, in the dark', async () => {
      await page.emulateMedia({ colorScheme: 'dark' })
      await link('the other').click({ button: 'right' })
      await expect(menu).toBeVisible()
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/15-dark-menu.png` })
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('the other')
      await page.emulateMedia({ colorScheme: 'light' })
    })
    await step('16 the keyboard opens it at the link', async () => {
      await link('the greeting').focus()
      await page.keyboard.press('Shift+F10')
      await expect(menu).toBeVisible()
      const [at, box] = [await link('the greeting').boundingBox(), await menu.boundingBox()]
      say('link and menu', at, box)
      expect(Math.abs((box?.x ?? 0) - (at?.x ?? 0))).toBeLessThan(200)
      await page.keyboard.press('Escape')
    })
    await step('17 a picture named by its path', async () => {
      const chip = page.getByRole('button', { name: 'the senders' }).first()
      await chip.click({ button: 'right' })
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/17-picture-menu.png` })
      await saved('chart.png', picture)
    })
    const viewer = page.locator('[data-image-viewer-root]')
    await step('19 a click on a picture opens it over the chat', async () => {
      await link('work/chart.png').click()
      const image = viewer.locator('img')
      await expect(image).toBeVisible()
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${PICS}/19-picture-over-the-chat.png` })
      const [download] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('button', { name: 'Download' }).click()])
      expect(download.suggestedFilename()).toBe('chart.png')
      await page.keyboard.press('Escape')
      await expect(viewer).toHaveCount(0)
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('chart.png')
    })
    await step('18 a file that is gone says so', async () => {
      rmSync(archive)
      await link('the archive').click()
      await menu.getByRole('menuitem', { name: 'Download' }).click()
      const alert = page.getByRole('alert').filter({ hasText: /\S/ }).first()
      await expect(alert).toBeVisible({ timeout: 15_000 })
      say('alert', await alert.textContent())
    })
    await step('20 the pictures of a message, one after the other', async () => {
      const blue = (await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 300 } })).toString('base64')
      const green = (await page.screenshot({ clip: { x: 0, y: 300, width: 300, height: 400 } })).toString('base64')
      // The scenario ends with a person's message in its own chat.
      const made = await call('session::create', { title: 'Three views' })
      say('pictures', await call('session::append', { session_id: made.session_id, message: { role: 'user', content: [{ type: 'text', text: 'Three views of it.' }, ...[blue, green, RED].map((data) => ({ type: 'image', mime: 'image/png', data }))], timestamp: Date.now() } }))
      await page.getByRole('button', { name: 'open Three views', exact: true }).getByText('Three views', { exact: true }).click({ position: { x: 4, y: 4 }, timeout: 30_000 })
      const chips = page.locator('[data-user-attachments] button[aria-label^="View "]')
      await expect(chips).toHaveCount(3, { timeout: 30_000 })
      await page.waitForTimeout(1_500)
      await chips.first().click()
      await expect(viewer.getByText('(1/3)')).toBeVisible()
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${PICS}/20-first-of-three.png` })
      await page.keyboard.press('ArrowRight')
      await expect(viewer.getByText('(2/3)')).toBeVisible()
      await viewer.getByRole('button', { name: 'Next picture' }).click()
      await expect(viewer.getByText('(3/3)')).toBeVisible()
      await page.keyboard.press('ArrowRight')
      await expect(viewer.getByText('(1/3)')).toBeVisible()
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(800)
      await page.screenshot({ path: `${PICS}/20-phone-dark.png` })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.emulateMedia({ colorScheme: 'light' })
      await page.keyboard.press('Escape')
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
