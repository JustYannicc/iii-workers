import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { registerWorker } from 'iii-browser-sdk'
import { startReady } from './zz-start'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 860 }, actionTimeout: 30_000 })
test.setTimeout(600_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
type Json = Record<string, unknown>
type Session = { session_id: string; metadata?: { fs_scope?: { root?: string }; project_id?: string } }

test('a chat whose folder is gone', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  page.on('console', (message) => message.type() === 'error' && console.log('TRY CONSOLE', message.text().slice(0, 400)))
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
  const dir = realpathSync(mkdtempSync('/tmp/gone-'))
  const shop = path.join(dir, 'shop')
  const garden = path.join(dir, 'garden')
  const away = path.join(dir, 'shop-moved')
  const home = path.join(dir, 'home')
  mkdirSync(shop)
  mkdirSync(garden)

  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: dir, stdio: ['ignore', log, log] })
  // The stack's scripted router lists no providers, and the console shows no model without one.
  const router = registerWorker(stack.ready.engine_url)
  const { model } = stack.ready
  router.registerFunction('router::provider::list', async () => ({
    providers: [{ id: model.provider, available: true, configured: true, credential_env_var: null, default_model: model.id }],
  }))
  router.registerFunction(`provider::${model.provider}::refresh_models`, async () => ({}))

  const call = async (id: string, payload: Json = {}) => {
    try {
      return (await stack.invoke(id, payload)) as Json
    } catch (error) {
      return { error: String((error as { message?: string }).message ?? JSON.stringify(error)) } as Json
    }
  }
  const sessions = async () => ((await call('session::list')).sessions ?? []) as Session[]
  const session = async (id: string) => (await sessions()).find((s) => s.session_id === id)
  const times = async (id: string, text: string) => JSON.stringify(await call('session::messages', { session_id: id })).split(text).length - 1
  const composer = page.getByLabel('message composer')
  const send = page.getByRole('button', { name: 'send message' })
  const notice = page.locator('[data-missing-folder]')
  const press = (name: string) => notice.getByRole('button', { name, exact: true }).click()
  const write = async (text: string) => {
    await composer.click()
    await composer.pressSequentially(text)
  }
  /** A reload shows a new chat, so the chat is opened from the list, as a person does. */
  const reopen = async () => {
    await page.reload()
    await page.getByRole('button', { name: /^open .*Water the plums/ }).first().click()
    await expect(page.locator('[data-message-role="user"]', { hasText: 'Water the plums' })).toHaveCount(1, { timeout: 30_000 })
  }

  try {
    await expect.poll(async () => (await call('shell::exec', { command: 'git', args: ['--version'], cwd: shop })).exit_code, { timeout: 60_000 }).toBe(0)
    say('project', await call('harness::projects::create', { name: 'Shop', color: 'teal', folders: [shop] }))
    await page.waitForTimeout(6_000)
    const known = new Set((await sessions()).map((s) => s.session_id))
    await page.goto(stack.consoleUrl)
    await expect(composer).toBeVisible({ timeout: 45_000 })
    await startReady(page, stack, say, () => picture('0-no-model'))
    await page.getByText('Shop', { exact: true }).first().hover()
    // By keyboard: the row's card covers the button while the mouse is there.
    await page.getByRole('button', { name: 'New conversation in Shop' }).focus()
    await page.keyboard.press('Enter')
    await write('Water the plums')
    await send.click()
    let id = ''
    await expect.poll(async () => (id = (await sessions()).find((s) => !known.has(s.session_id))?.session_id ?? ''), { timeout: 60_000 }).not.toBe('')
    await expect.poll(() => times(id, 'Water the plums'), { timeout: 60_000 }).toBeGreaterThan(0)
    say('the chat', (await session(id))?.metadata)
    expect((await session(id))?.metadata?.fs_scope?.root).toBe(shop)
    await expect(notice).toHaveCount(0)

    // 1. The folder moves away. Opening the chat leaves it where it is.
    renameSync(shop, away)
    await reopen()
    await expect(notice).toBeVisible({ timeout: 30_000 })
    await expect(notice).toContainText(shop)
    await picture('1-gone')
    await write('Then feed the bees')
    await send.click()
    await expect(page.getByText('nothing was sent')).toBeVisible()
    await expect(composer).toContainText('Then feed the bees')
    await page.waitForTimeout(3_000)
    expect(await times(id, 'Then feed the bees')).toBe(0)
    expect((await session(id))?.metadata?.fs_scope?.root).toBe(shop)
    await picture('2-not-sent')
    say('OK 1 it stays, nothing is sent, the text is still there')

    // 2. Still gone, then back.
    await press('Check again')
    await page.waitForTimeout(2_000)
    await expect(notice).toBeVisible()
    renameSync(away, shop)
    await press('Check again')
    await expect(notice).toHaveCount(0, { timeout: 30_000 })
    await send.click()
    await expect.poll(() => times(id, 'Then feed the bees'), { timeout: 60_000 }).toBeGreaterThan(0)
    expect((await session(id))?.metadata?.fs_scope?.root).toBe(shop)
    say('OK 2 it goes on when the folder is back')

    // 3. Another folder. At phone width, dark.
    renameSync(shop, away)
    await page.emulateMedia({ colorScheme: 'dark' })
    await reopen()
    await expect(notice).toBeVisible({ timeout: 30_000 })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(1_000)
    await picture('3-phone')
    const wide = await page.evaluate(() => document.documentElement.scrollWidth)
    say('phone: page width', wide)
    expect(wide).toBeLessThanOrEqual(390)
    await page.setViewportSize({ width: 1280, height: 860 })
    await press('Choose folder')
    const list = page.getByRole('dialog')
    await expect(list).toBeVisible()
    await page.keyboard.type(`${garden}/`)
    await page.waitForTimeout(2_000)
    await picture('4-choose')
    await list.getByRole('button', { name: /^Add folder/ }).last().click()
    await expect(notice).toHaveCount(0, { timeout: 30_000 })
    await expect.poll(async () => (await session(id))?.metadata?.fs_scope?.root, { timeout: 30_000 }).toBe(garden)
    await expect(composer).toBeFocused()
    say('OK 3 another folder', (await session(id))?.metadata)
    await picture('5-chosen')

    // 4. Without a project. With no default folder it stays, and says so.
    rmSync(garden, { recursive: true })
    await reopen()
    await expect(notice).toBeVisible({ timeout: 30_000 })
    await press('Go on without a project')
    await expect(page.getByText('There is no default folder to go on in')).toBeVisible()
    await expect(notice).toBeVisible()
    expect((await session(id))?.metadata?.fs_scope?.root).toBe(garden)
    say('OK 4a no default folder: it stays')
    // The test stack has it off.
    mkdirSync(home)
    let entry = ''
    for (const name of ['default-harness', 'harness']) {
      const value = (await call('configuration::get', { id: name, raw: true })).value as Json | undefined
      if (!value || !('default_filesystem_root' in value)) continue
      entry = name
      say('default folder', name, await call('configuration::set', { id: name, value: { ...value, default_filesystem_root: home } }))
    }
    expect(entry).not.toBe('')
    await expect.poll(async () => (await call('harness::filesystem::info')).default_root, { timeout: 30_000 }).toBe(home)
    await reopen()
    await expect(notice).toBeVisible({ timeout: 30_000 })
    await press('Go on without a project')
    await expect(notice).toHaveCount(0, { timeout: 30_000 })
    await page.waitForTimeout(3_000)
    say('without a project', (await session(id))?.metadata)
    expect((await session(id))?.metadata?.fs_scope?.root).toBe(home)
    await picture('6-without')
    await write('And the hens')
    await send.click()
    await expect.poll(() => times(id, 'And the hens'), { timeout: 60_000 }).toBeGreaterThan(0)
    say('OK 4 it goes on without a project')
  } catch (error) {
    await picture('failed').catch(() => undefined)
    throw error
  } finally {
    ide.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})
