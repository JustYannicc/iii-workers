import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1440, height: 900 } })
test.setTimeout(900_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
type Json = Record<string, unknown>
type Session = { session_id: string; metadata?: { fs_scope?: { root?: string }; project_id?: string } }

test('chats in worktrees of their own, in a running console', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const dir = realpathSync(mkdtempSync('/tmp/n22-'))
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })

  // A remote that is one commit ahead of the person's checkout, which has an edit of its own.
  const remote = path.join(dir, 'remote.git')
  const seed = path.join(dir, 'seed')
  const shop = path.join(dir, 'shop')
  mkdirSync(seed)
  git(seed, 'init', '-q', '-b', 'main')
  mkdirSync(path.join(seed, 'web'))
  writeFileSync(path.join(seed, 'web/app.txt'), 'one\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-q', '-m', 'Begin')
  git(dir, 'clone', '-q', '--bare', seed, remote)
  git(dir, 'clone', '-q', remote, shop)
  writeFileSync(path.join(seed, 'web/app.txt'), 'two\n')
  git(seed, 'commit', '-qam', 'Newest on the remote')
  git(seed, 'push', '-q', remote, 'main')
  const newest = git(seed, 'rev-parse', 'HEAD')
  writeFileSync(path.join(shop, 'web/app.txt'), 'the person is typing here\n')
  // A slow checkout on demand.
  const slow = path.join(dir, 'slow')
  const hook = path.join(shop, '.git/hooks/post-checkout')
  writeFileSync(hook, `#!/bin/sh\n[ -f '${slow}' ] && sleep 10\nexit 0\n`)
  chmodSync(hook, 0o755)

  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const engine = stack.ready.engine_url
  const ide = spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', engine], { cwd: dir, stdio: ['ignore', log, log] })
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).stack ?? error).slice(0, 1800))
      await picture(`failed-${failed.length}`).catch(() => undefined)
    }
  }
  const call = async (id: string, payload: Json = {}) => {
    try {
      return (await stack.invoke(id, payload)) as Json
    } catch (error) {
      return { error: String((error as { message?: string }).message ?? JSON.stringify(error)) } as Json
    }
  }
  const until = async <T>(what: string, read: () => Promise<T | undefined | false> | T | undefined | false, ms = 60_000): Promise<T> => {
    const end = Date.now() + ms
    let last: unknown
    while (Date.now() < end) {
      const got = await read()
      if (got) return got as T
      last = got
      await page.waitForTimeout(500)
    }
    throw new Error(`never: ${what} (${JSON.stringify(last)})`)
  }
  const sessions = async () => ((await call('session::list')).sessions ?? []) as Session[]
  const root = (s?: Session) => s?.metadata?.fs_scope?.root
  const known = new Set<string>()
  const newSession = () =>
    until('a new session', async () => {
      const fresh = (await sessions()).find((s) => !known.has(s.session_id))
      if (fresh) known.add(fresh.session_id)
      return fresh
    })
  const worktrees = () => git(shop, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
  const composer = page.getByLabel('message composer')
  const write = async (text: string) => {
    await composer.click()
    await composer.pressSequentially(text)
    await expect(composer).toContainText(text)
  }
  const sendButton = page.getByRole('button', { name: 'send message' })
  const newChat = async () => {
    await page.getByRole('button', { name: /^New chat/ }).first().click()
    await expect(composer).toHaveText('')
  }

  try {
    await until('the IDE worker', async () => (await call('shell::exec', { command: 'git', args: ['--version'], cwd: shop })).exit_code === 0)
    for (const s of await sessions()) known.add(s.session_id)
    say('settings', await call('harness::chat-settings::set', { patch: { worktrees: { new_chats: true, tidy_after_days: 1 } } }))
    const scripts = [
      { id: 'setup', name: 'Setup', command: `printf '%s\\n%s\\n%s\\n' "$PWD" "$III_PROJECT_DIR" "$III_WORKTREE_DIR" >> '${dir}/setup.txt'; sleep 8`, on_worktree_create: true, wait: true },
      { id: 'done', name: 'Tidy', command: `printf '%s\\n' "$III_WORKTREE_DIR" >> '${dir}/done.txt'`, on_done: true },
      { id: 'bad', name: 'Check', command: 'echo no lockfile; exit 3' },
    ]
    const made = await call('harness::projects::create', { name: 'Shop', color: 'teal', folders: [shop], scripts })
    say('project', made)
    say('folder', await call('harness::folders::upsert', { path: path.join(shop, 'web') }))
    // The harness hears of new functions with a short delay.
    await page.waitForTimeout(6_000)
    await page.goto(stack.consoleUrl)
    await expect(page.locator('[data-chat-session-id]')).toHaveCount(1)
    await page.waitForTimeout(2_000)

    let first: Session | undefined
    await step('1 a new chat works in its own worktree, from the remote, after its setup script', async () => {
      await write(stack.ready.message)
      await sendButton.click()
      // Nobody has typed or seen this command here: it asks, and the message waits.
      const setup = page.locator('[data-script-run="setup"]')
      await expect(setup).toHaveAttribute('data-state', 'asking', { timeout: 60_000 })
      await expect(setup).toContainText('III_WORKTREE_DIR')
      await picture('0-asks')
      expect(existsSync(`${dir}/setup.txt`)).toBe(false)
      await setup.getByRole('button', { name: 'Run', exact: true }).click()
      await expect(setup).toHaveAttribute('data-state', 'running')
      await picture('1-setup')
      first = await newSession()
      say('session', first)
      const folder = root(first) as string
      expect(folder.startsWith(`${shop}.`)).toBe(true)
      expect(folder.endsWith('/web')).toBe(true)
      expect(git(folder, 'rev-parse', 'HEAD')).toBe(newest)
      expect(readFileSync(path.join(shop, 'web/app.txt'), 'utf8')).toBe('the person is typing here\n')
      // Held until the script ends, then answered.
      expect(await page.locator('[data-message-role="assistant"]').count()).toBe(0)
      await expect(page.getByText('console fixture complete')).toBeVisible({ timeout: 60_000 })
      await expect(page.getByText(/works in its own worktree/)).toBeVisible()
      const told = readFileSync(`${dir}/setup.txt`, 'utf8').trim().split('\n')
      say('the script was told', told)
      expect(told.slice(1)).toEqual([shop, folder.slice(0, -4)])
      expect((await call('session::get', { session_id: first.session_id })).error).toBeUndefined()
      await picture('2-answered')
    })

    await step('2 the panel: the folder, its menu, a script that fails', async () => {
      const pane = page.locator('[data-context-pane-button]')
      if ((await pane.getAttribute('aria-label')) !== 'Hide context pane') await pane.click()
      await page.getByRole('button', { name: `Folder ${root(first)}` }).click()
      await expect(page.getByRole('menuitem', { name: 'New chat in this folder' })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: 'Move to a new worktree' })).toBeVisible()
      await picture('3-menu')
      await page.getByRole('menuitem', { name: /Check/ }).click()
      const bad = page.locator('[data-script-run="bad"]')
      await bad.getByRole('button', { name: "Don't run" }).click()
      await expect(bad).toHaveCount(0)
      await page.getByRole('button', { name: `Folder ${root(first)}` }).click()
      await page.getByRole('menuitem', { name: /Check/ }).click()
      await bad.getByRole('button', { name: 'Run', exact: true }).click()
      await expect(page.locator('[data-script-run="bad"][data-state="failed"]')).toContainText('no lockfile', { timeout: 30_000 })
      await picture('4-script-failed')
    })

    await step('3 Stop while the worktree is made gives the message back, and the next send uses it', async () => {
      await newChat()
      writeFileSync(slow, '')
      const before = worktrees().length
      await write('Stop me')
      await sendButton.click()
      const stop = page.getByRole('button', { name: 'stop generating' })
      await expect(stop).toBeVisible({ timeout: 10_000 })
      await picture('5-starting')
      await stop.click()
      await expect(composer).toContainText('Stop me', { timeout: 5_000 })
      expect((await sessions()).filter((s) => !known.has(s.session_id))).toEqual([])
      rmSync(slow)
      await sendButton.click()
      const session = await newSession()
      expect(root(session)?.startsWith(`${shop}.`)).toBe(true)
      expect(worktrees().length).toBe(before + 1)
    })

    await step('4 a reload while it starts gives the message back', async () => {
      await page.waitForTimeout(10_000)
      await newChat()
      writeFileSync(slow, '')
      await write('Reload me')
      await sendButton.click()
      await expect(page.getByRole('button', { name: 'stop generating' })).toBeVisible({ timeout: 10_000 })
      await page.waitForTimeout(1_500)
      await page.reload()
      await expect(composer).toContainText('Reload me', { timeout: 30_000 })
      await picture('6-after-reload')
      rmSync(slow)
      expect((await sessions()).filter((s) => !known.has(s.session_id))).toEqual([])
      await page.waitForTimeout(12_000)
      await composer.click()
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.press('Backspace')
    })

    await step('5 a chat that has started moves, and what is not committed stays', async () => {
      await call('session::patch-meta', { session_id: stack.ready.session.id, set: { fs_scope: { root: shop } } })
      await openSession(page, stack)
      const pane = page.locator('[data-context-pane-button]')
      if ((await pane.getAttribute('aria-label')) !== 'Hide context pane') await pane.click()
      await page.getByRole('button', { name: `Folder ${shop}` }).click()
      await page.getByRole('menuitem', { name: 'Move to a new worktree' }).click()
      await expect(page.getByRole('dialog').or(page.getByRole('alertdialog'))).toContainText('not committed')
      await picture('7-move')
      await page.getByRole('button', { name: 'Move', exact: true }).click()
      const moved = await until('the chat has moved', async () => {
        const now = root((await sessions()).find((s) => s.session_id === stack.ready.session.id))
        return now !== shop && now
      })
      expect(git(moved, 'rev-parse', 'HEAD')).toBe(git(shop, 'rev-parse', 'HEAD'))
      expect(readFileSync(path.join(shop, 'web/app.txt'), 'utf8')).toBe('the person is typing here\n')
    })

    await step('6 archiving a chat runs the done script once, and only after a yes', async () => {
      const other = [...known].map((id) => id).at(-1) as string
      say('archive without a yes', await call('session::archive', { session_id: other }))
      await page.waitForTimeout(8_000)
      expect(existsSync(`${dir}/done.txt`)).toBe(false)
      const list = (await call('harness::projects::list')).projects as { id: string; scripts?: Json[] }[]
      say('confirmed', list.flatMap((p) => p.scripts ?? []).map((x) => [x.id, x.confirmed ?? false]))
      // The person's yes, as the console sends it.
      const done = scripts[1]
      const said = await page.evaluate(() => sessionStorage.length)
      say('held in the tab', said)
      say('confirm', await call('harness::projects::confirm-scripts', { project_id: (made.project as { id: string }).id, scripts: [{ id: done.id, command: done.command }] }))
      say('archive', await call('session::archive', { session_id: first?.session_id as string }))
      await until('the script ran', () => existsSync(`${dir}/done.txt`))
      await page.waitForTimeout(3_000)
      expect(readFileSync(`${dir}/done.txt`, 'utf8')).toBe(`${root(first)?.slice(0, -4)}\n`)
    })

    await step('7 the clean-up takes an old worktree away and leaves what is needed', async () => {
      const make = async (branch: string) => {
        const got = await call('shell::worktree::create', { path: shop, branch, from_remote: false })
        say(branch, got)
        return got.path as string
      }
      const [old, edited, secret, fresh] = [await make('old'), await make('edited'), await make('secret'), await make('fresh')]
      writeFileSync(path.join(shop, '.git/info/exclude'), '.env\n')
      writeFileSync(path.join(edited, 'notes.txt'), 'only here')
      writeFileSync(path.join(secret, '.env'), 'KEY=only-here')
      for (const branch of ['old', 'edited', 'secret']) {
        const admin = git(path.join(dir, `shop.${branch}`), 'rev-parse', '--absolute-git-dir')
        execFileSync('sh', ['-c', 'find "$1" "$2" -exec touch -h -d "3 days ago" {} +', 'sh', admin, path.join(dir, `shop.${branch}`)])
      }
      say('sweep', await call('harness::sweep-pending'))
      await until('the old one is gone', () => !existsSync(old), 90_000)
      expect([path.join(edited, 'notes.txt'), path.join(secret, '.env'), fresh].filter((x) => !existsSync(x))).toEqual([])
      expect(git(shop, 'branch', '--list', 'old')).toBe('')
      for (const s of await sessions()) if (root(s)) expect(existsSync(root(s) as string)).toBe(true)
      say('left', worktrees())
    })

    await step('8 the settings and the project dialog', async () => {
      await page.goto(`${stack.consoleUrl}#/configuration`)
      const row = page.getByText('Remove unused worktrees')
      await row.scrollIntoViewIfNeeded({ timeout: 30_000 })
      await expect(page.getByRole('switch', { name: 'New chats in their own worktree' })).toBeChecked()
      await picture('8-settings')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(1_000)
      await row.scrollIntoViewIfNeeded()
      await picture('9-settings-phone')
    })
    expect(failed).toEqual([])
    say('ALL STEPS DONE')
  } finally {
    ide.kill('SIGTERM')
  }
})
