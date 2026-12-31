import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 })
test.setTimeout(240_000)
const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

test('what a file link in a chat offers', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const top = mkdtempSync('/tmp/orchard-')
  const shop = path.join(top, 'orchard')
  const home = path.join(top, 'home')
  const put = (file: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(top, file)), { recursive: true })
    writeFileSync(path.join(top, file), content)
  }
  put('orchard/.git/HEAD', 'ref: refs/heads/main\n')
  put('orchard/src/gate.ts', Array.from({ length: 40 }, (_, i) => `// step ${i + 1} of the gate`).join('\n'))
  put('orchard/out/pack.zip', Buffer.from([80, 75, 5, 6, ...Array(18).fill(0)]))
  put('home/n/rules.md', Array.from({ length: 30 }, (_, i) => `rule ${i + 1}`).join('\n'))
  put('home/old/n/rules.md', 'the old rules\n')
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/menu-${name.replace(/\W+/g, '-').slice(0, 50)}-failed.png` }).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
    await page.screenshot({ path: `${PICS}/menu-${name.replace(/\W+/g, '-').slice(0, 50)}.png` }).catch(() => undefined)
  }
  const session_id = stack.ready.session.id
  const call = async (id: string, payload: Record<string, unknown>) => {
    try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as Error).message ?? error) } }
  }
  const log = openSync(path.join(PICS, 'ide-menu.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: shop, env: { ...process.env, HOME: home }, stdio: ['ignore', log, log] })
  try {
    for (let i = 0; i < 40; i++) {
      const got = await call('shell::exec', { command: 'pwd', args: [], cwd: shop })
      if (got.exit_code === 0) break
      if (i === 39) say('the shell never answered', got)
      await page.waitForTimeout(1_000)
    }
    await call('session::patch-meta', { session_id, set: { fs_scope: { root: shop } } })
    const text = 'See [the gate](src/gate.ts:12), [the pack](out/pack.zip) and [the rules](~/n/rules.md:20).'
    await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end', model: 'made-up', provider: 'made-up', timestamp: Date.now() } })
    await openSession(page, stack)
    const link = (name: string) => page.locator('[data-message-role="assistant"]').last().getByRole('button', { name, exact: true }).first()
    const menu = page.getByRole('menu')
    const pick = (name: string) => menu.getByRole('menuitem', { name, exact: true }).click()
    await step('1 the menu of a link, and its download', async () => {
      await link('the gate').click({ button: 'right' })
      await expect(menu.getByRole('menuitem')).toHaveText(['Download', 'Copy relative path', 'Copy full path'], { timeout: 10_000 })
      await page.screenshot({ path: `${PICS}/menu-open.png` })
      const saved = page.waitForEvent('download')
      await pick('Download')
      const file = await saved
      expect(file.suggestedFilename()).toBe('gate.ts')
      expect(readFileSync((await file.path()) as string, 'utf8')).toContain('step 40 of the gate')
      await expect(link('the gate')).toBeFocused()
    })
    await step('2 a file of the home folder', async () => {
      await link('the rules').click({ button: 'right' })
      const saved = page.waitForEvent('download')
      await pick('Download')
      expect(readFileSync((await (await saved).path()) as string, 'utf8')).toContain('rule 30')
    })
    await step('3 an archive has the menu on a click', async () => {
      await link('the pack').click()
      await expect(menu.getByRole('menuitem', { name: 'Show in IDE' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    })
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (/file-link/.test(key)) localStorage.removeItem(key)
    })
    const window = page.getByRole('dialog')
    await step('4 the setting opens a window over the chat', async () => {
      await page.evaluate(() => localStorage.setItem('iii-file-link-target', 'window'))
      await openSession(page, stack)
      await link('the gate').click({ timeout: 30_000 })
      await expect(window.locator('.monaco-editor').getByText('step 12 of the gate').first()).toBeVisible({ timeout: 25_000 })
    })
    await step('5 it closes and gives the keyboard back', async () => {
      await page.waitForTimeout(600)
      await page.keyboard.press('Escape')
      await expect(window).toHaveCount(0, { timeout: 5_000 })
      await expect(link('the gate')).toBeFocused()
    })
    await step('6 the archive in the window keeps the keyboard there', async () => {
      await link('the pack').click()
      await pick('Show in IDE')
      await expect(window).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(700)
      expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)).toBe(true)
      await page.keyboard.press('Escape')
      await expect(window).toHaveCount(0, { timeout: 5_000 })
    })
    await step('7 a home file goes to the panel on its line', async () => {
      await link('the rules').click()
      await expect(window.locator('.monaco-editor').getByText('rule 20', { exact: true }).first()).toBeVisible({ timeout: 20_000 })
      await window.getByRole('button', { name: 'Open in panel' }).click()
      await expect(window).toHaveCount(0, { timeout: 5_000 })
      await expect(page.locator('.monaco-editor').getByText('rule 20', { exact: true }).first()).toBeVisible({ timeout: 20_000 })
    })
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
