import { spawn } from 'node:child_process'
import { mkdirSync, openSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 15_000 })
test.setTimeout(600_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const HOME = '/home/ada'
const CHATS = `${HOME}/chats`
type Json = Record<string, unknown>

test('chats without a project have their own folders, in a running console', async ({ page, stack }) => {
  page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
  const call = async (id: string, payload: Json = {}) => (await stack.invoke(id, payload)) as Json
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--url', stack.ready.engine_url], { cwd: HOME, env: { ...process.env, HOME }, stdio: ['ignore', log, log] })
  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).stack ?? error).slice(0, 1800))
      await picture(`failed-${failed.length}`).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  const send = async (message: string, more: Json) => {
    const { session_id: _id, session: _session, idempotency_key: _key, ...rest } = stack.ready.send as Json
    return (await call('harness::send', { ...rest, message, ...more })) as { session_id: string }
  }
  const scopeOf = async (id: string) => ((await call('session::get', { session_id: id })).meta as { metadata: Json }).metadata.fs_scope as { root?: string; own?: boolean; shared_root?: string } | undefined
  const none = { session: { title: 'Regex for log lines', metadata: { surface: 'console', title_manual: true, project_id: 'none' } } }
  const folders = () => readdirSync(`${CHATS}/scratch`).sort()
  const row = (title: string) => page.getByRole('button', { name: `open ${title}`, exact: true })

  try {
    const entries = ((await call('configuration::list', {})) as { configurations?: { id: string }[]; entries?: { id: string }[] })
    const ids = (entries.configurations ?? entries.entries ?? []).map((entry) => entry.id)
    const id = ids.find((name) => /harness$/.test(name)) as string
    say('settings', id, ids.length)
    const now = (await call('configuration::get', { id })) as { value?: Json }
    await call('configuration::set', { id, value: { ...(now.value ?? {}), default_filesystem_root: CHATS } })
    await expect.poll(async () => (await call('harness::filesystem::info')).default_root, { timeout: 30_000 }).toBe(CHATS)

    let first = ''
    await step('1 the first message makes the folder, the second stays in it', async () => {
      first = (await send('Regex for log lines, please', none)).session_id
      const scope = await scopeOf(first)
      say('first', scope)
      expect(scope?.own).toBe(true)
      expect(scope?.shared_root).toBe(CHATS)
      expect(scope?.root).toMatch(/^\/home\/ada\/chats\/scratch\/\d{4}-\d\d-\d\d-regex-for-log-lines-please-[0-9a-f]{8}$/)
      await send('And dates?', { session_id: first })
      expect(await scopeOf(first)).toEqual(scope)
      expect(folders()).toHaveLength(1)
    })
    await step('2 another chat gets another one, a schedule none', async () => {
      const second = (await send('Compare two CSV files', { session: { ...none.session, title: 'Compare two CSV files' } })).session_id
      expect((await scopeOf(second))?.root).not.toBe((await scopeOf(first))?.root)
      const schedule = (await send('Any news?', { session: { title: 'Morning report' } })).session_id
      expect((await scopeOf(schedule))?.root).toBe(CHATS)
      say('folders', folders())
      expect(folders()).toHaveLength(2)
    })
    await step('3 a folder the person picked holds, and a default never replaces it', async () => {
      const id = ((await call('session::create', { title: 'Notes', metadata: { surface: 'console', title_manual: true, project_id: 'none' } })) as { session_id: string }).session_id
      await call('session::patch-meta', { session_id: id, set: { fs_scope: { root: `${HOME}/notes` } } })
      const kept = (await call('session::patch-meta', { session_id: id, set_new: { fs_scope: { root: CHATS } } })).meta as { metadata: Json }
      expect(kept.metadata.fs_scope).toEqual({ root: `${HOME}/notes` })
      await send('Sort these notes', { session_id: id, session: undefined })
      expect(await scopeOf(id)).toEqual({ root: `${HOME}/notes` })
      expect(folders()).toHaveLength(2)
    })
    await step('4 how it looks in the console', async () => {
      await page.goto(stack.consoleUrl)
      await expect(row('Regex for log lines')).toBeVisible({ timeout: 40_000 })
      await page.waitForTimeout(1_500)
      await picture('1-list')
      await row('Regex for log lines').click({ position: { x: 60, y: 10 } })
      await page.waitForTimeout(2_000)
      await picture('2-open')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
