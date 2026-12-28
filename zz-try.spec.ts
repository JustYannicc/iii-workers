import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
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
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, stdio: ['ignore', log, log] })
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
    const text = 'Look at [the greeting](work/greet.txt:12) and [the other](work/other.txt).'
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
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
