import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('several files picked in the explorer', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const shop = path.join(mkdtempSync('/tmp/garden-'), 'garden')
  const put = (file: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(shop, file)), { recursive: true })
    writeFileSync(path.join(shop, file), text)
  }
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('a-first.txt', 'the first\n')
  put('b-second.bin', Buffer.from(Array.from({ length: 3_000_000 }, (_, i) => (i * 7) % 256)))
  put('c-third.txt', 'the third\n')
  put('d-fourth.txt', 'the fourth\n')
  put('sub/inner.txt', 'inside\n')
  // The worker makes this folder itself a moment later, and the rows move under the pointer.
  put('data/kept.txt', 'x\n')
  const log = openSync(path.join(PICS, 'ide-several.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, stdio: ['ignore', log, log] })
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/several-${name.replace(/\W+/g, '-').slice(0, 50)}-failed.png` }).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
    await page.screenshot({ path: `${PICS}/several-${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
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
    await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } })
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text: 'See [the fourth](d-fourth.txt).' }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const row = (name: string) => page.locator('[data-type="item"][data-item-path="' + name + '"]').first()
    const picked = () => page.locator('[data-type="item"][data-item-selected]').evaluateAll((rows) => [...new Set(rows.map((r) => r.getAttribute('data-item-path')))].sort())
    const saved: { name: string; at: string }[] = []
    page.on('download', async (download) => saved.push({ name: download.suggestedFilename(), at: await download.path() }))
    const download = page.getByRole('menuitem', { name: /^Download/ })
    await step('1 the explorer', async () => {
      await page.setViewportSize({ width: 1900, height: 900 })
      await page.getByRole('button', { name: 'the fourth', exact: true }).first().click()
      await expect(page.getByText('the fourth').nth(1)).toBeVisible({ timeout: 20_000 })
      if (!(await row('a-first.txt').isVisible())) {
        await page.keyboard.press('Control+k')
        await page.getByRole('dialog').getByRole('textbox').fill('>show the explorer')
        await page.getByRole('dialog').getByRole('button', { name: /Show the explorer/ }).first().click()
      }
      await expect(row('a-first.txt')).toBeVisible({ timeout: 10_000 })
      say('picked', await picked())
    })
    await step('2 three rows, and a change on the disk', async () => {
      await row('a-first.txt').click()
      await row('b-second.bin').click({ modifiers: ['Control'] })
      await row('c-third.txt').click({ modifiers: ['Control'] })
      say('picked', await picked())
      expect(await picked()).toEqual(['a-first.txt', 'b-second.bin', 'c-third.txt'])
      put('e-new.txt', 'new\n')
      await expect(row('e-new.txt')).toBeVisible({ timeout: 10_000 })
      expect(await picked()).toEqual(['a-first.txt', 'b-second.bin', 'c-third.txt'])
      await expect(page.getByText('the first').first()).toBeVisible()
    })
    await step('3 they are saved', async () => {
      await row('b-second.bin').click({ button: 'right' })
      await expect(download).toHaveText(/Download 3 files/)
      await page.screenshot({ path: `${PICS}/several-3-menu.png` })
      await download.click()
      await expect.poll(() => saved.length, { timeout: 15_000 }).toBe(3)
      say('saved', saved.map(({ name }) => name))
      for (const { name, at } of saved) expect(readFileSync(at).equals(readFileSync(path.join(shop, name)))).toBe(true)
    })
    await step('3b a range upwards opens nothing, and neither does a picked file that goes', async () => {
      await row('d-fourth.txt').click()
      await expect(page.getByText('the fourth').nth(1)).toBeVisible({ timeout: 10_000 })
      await row('c-third.txt').click()
      await expect(page.getByText('the third').first()).toBeVisible({ timeout: 10_000 })
      await row('a-first.txt').click({ modifiers: ['Shift'] })
      expect(await picked()).toEqual(['a-first.txt', 'b-second.bin', 'c-third.txt'])
      await page.waitForTimeout(800)
      await expect(page.getByText('the third').first()).toBeVisible()
      await row('b-second.bin').click({ modifiers: ['Control'] })
      rmSync(path.join(shop, 'c-third.txt'))
      await expect(row('c-third.txt')).toHaveCount(0, { timeout: 10_000 })
      await page.waitForTimeout(800)
      await expect(page.locator('.monaco-editor').getByText('the first')).toHaveCount(0)
      put('c-third.txt', 'the third\n')
      await expect(row('c-third.txt')).toBeVisible({ timeout: 10_000 })
    })
    await step('4 another row means only that one', async () => {
      await row('d-fourth.txt').click({ button: 'right' })
      await expect(download).toHaveText('Download')
      await page.keyboard.press('Escape')
    })
    await step('5 a plain click is one again', async () => {
      await row('c-third.txt').click()
      await expect(page.getByText('the third').first()).toBeVisible({ timeout: 10_000 })
      expect(await picked()).toEqual(['c-third.txt'])
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
