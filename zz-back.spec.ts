import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

test('a chat whose worktree was cleaned up', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  page.on('console', (message) => message.type() === 'error' && console.log('TRY CONSOLE', message.text().slice(0, 400)))
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
  const dir = realpathSync(mkdtempSync('/tmp/back-'))
  const shop = path.join(dir, 'shop')
  mkdirSync(shop)
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim()
  git(shop, 'init', '-q')
  writeFileSync(path.join(shop, 'plums.txt'), 'as committed\n')
  git(shop, 'add', '.')
  git(shop, 'commit', '-qm', 'plums')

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
    const made = await call('shell::worktree::create', { path: shop, branch: 'water', from_remote: false })
    say('worktree', made)
    const tree = made.path as string
    expect(existsSync(path.join(tree, 'plums.txt'))).toBe(true)
    const cleanUp = async () => {
      const gone = await call('shell::worktree::remove', { path: tree })
      say('cleaned up', gone)
      expect(existsSync(tree)).toBe(false)
      expect(git(shop, 'branch', '--format=%(refname:short)')).toBe('main')
    }
    say('project', await call('harness::projects::create', { name: 'Shop', color: 'teal', folders: [tree] }))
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
    const root = async () => (await session(id))?.metadata?.fs_scope?.root
    expect(await root()).toBe(tree)
    await page.waitForTimeout(3_000)

    // 1. Cleaned up. The chat says so, and the button brings the files first.
    await cleanUp()
    await reopen()
    await expect(notice).toContainText("This chat's worktree was cleaned up", { timeout: 30_000 })
    await expect(notice).toContainText('on branch water')
    await picture('1-cleaned-up')
    await press('Bring it back')
    await expect(notice).toHaveCount(0, { timeout: 60_000 })
    expect(readFileSync(path.join(tree, 'plums.txt'), 'utf8')).toBe('as committed\n')
    expect(git(tree, 'branch', '--show-current')).toBe('water')
    await expect(page.getByText("this chat's worktree is back")).toBeVisible()
    await expect(composer).toBeFocused()
    expect(await root()).toBe(tree)
    await picture('2-back')
    say('OK 1 the button')

    // 2. Again, and only a message. At phone width, dark.
    await cleanUp()
    await page.emulateMedia({ colorScheme: 'dark' })
    await reopen()
    await expect(notice).toBeVisible({ timeout: 30_000 })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(1_000)
    await picture('3-phone')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.setViewportSize({ width: 1280, height: 860 })
    await write('Then feed the bees')
    await send.click()
    await expect.poll(() => times(id, 'Then feed the bees'), { timeout: 90_000 }).toBeGreaterThan(0)
    expect(existsSync(path.join(tree, 'plums.txt'))).toBe(true)
    expect(await root()).toBe(tree)
    await expect(notice).toHaveCount(0)
    await picture('4-sent')
    say('OK 2 the message')

    // 3. Its branch is gone for good: nothing is sent, and the text stays.
    await cleanUp()
    git(shop, 'for-each-ref', '--format=delete %(refname)', 'refs/iii').split('\n').forEach((line) => line && git(shop, 'update-ref', '-d', line.replace('delete ', '')))
    await reopen()
    await expect(notice).toContainText("folder isn't there any more", { timeout: 30_000 })
    await write('And the hens')
    await send.click()
    await expect(page.getByText('nothing was sent')).toBeVisible()
    await expect(composer).toContainText('And the hens')
    expect(await times(id, 'And the hens')).toBe(0)
    expect(existsSync(tree)).toBe(false)
    await picture('5-gone-for-good')
    say('OK 3 nothing to bring back')
  } catch (error) {
    await picture('failed').catch(() => undefined)
    throw error
  } finally {
    ide.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})
