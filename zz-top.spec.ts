import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 8_000 })
test.setTimeout(240_000)

const BIN = process.env.TRY_BIN as string
const NEW = process.env.TRY_SIDE === 'after'
const PICS = `${process.env.TRY_PICS as string}/${process.env.TRY_SIDE}`
const HOME = '/home/ada'
type Json = Record<string, unknown>

test('the keys for a new chat', async ({ page, stack }) => {
  page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const picture = async (name: string) => {
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${PICS}/${name}.png` })
  }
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
      say('FAILED', name, String((error as Error).stack ?? error).slice(0, 1500))
      await picture(`failed-${failed.length}`).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  const list = page.getByRole('combobox', { name: /^New chat in/ })
  const field = page.locator('input[aria-label="Search the ADE"]')
  const create = page.getByRole('button', { name: 'New chat', exact: true }).first()
  const seen = () => page.getByRole('option').allInnerTexts()

  try {
    await expect.poll(() => call('shell::workspace::validate', { path: HOME }).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
    const projects: [string, string, string[]][] = [
      ['shop', 'teal', ['Checkout copy pass', 'Webhook retries', 'Upgrade React to 19']],
      ['weather-app', 'blue', ['Rain radar on the phone', 'Dark map tiles']],
      ['notes', 'rose', ['Search in archived notes']],
    ]
    for (const [name, color, chats] of projects) {
      const folder = `${HOME}/${name}`
      const made = (await call('harness::projects::create', { name, color, folders: [folder] })) as { project?: { id?: string }; id?: string }
      const project_id = made.project?.id ?? made.id
      if (!project_id) say('no project id in', made)
      for (const [index, title] of chats.entries())
        await call('session::ensure', { session_id: `c-${name}-${index}`, title, metadata: { surface: 'console', title_manual: true, project_id, fs_scope: { root: folder } } })
    }
    await call('session::ensure', { session_id: 'c-loose', title: 'A loose chat', metadata: { surface: 'console', title_manual: true, project_id: 'none' } })
    for (const name of ['notes', 'weather-app', 'shop'])
      await call('harness::folders::upsert', { path: `${HOME}/${name}` }).catch((error) => say('upsert', String(error).slice(0, 200)))

    await page.goto(stack.consoleUrl)
    await expect(page.getByRole('button', { name: 'open Webhook retries', exact: true })).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(1_500)
    const editor = page.locator('.composer-shell [contenteditable="true"]').first()
    const open = async (title: string) => {
      await page.getByRole('button', { name: `open ${title}`, exact: true }).click()
      await expect(editor).toBeVisible()
      await editor.click()
    }
    const asks = async (name: string) => {
      await expect(list).toBeFocused()
      await picture(name)
      say('asks', await seen())
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    for (const round of ['first', 'second']) {
      await step(`New in a chat without a project, ${round}`, async () => {
        await open('A loose chat')
        await create.click()
        await asks(`1-loose-click-${round}`)
      })
      await step(`the key in a chat without a project, ${round}`, async () => {
        await open('A loose chat')
        await page.keyboard.press('Alt+Shift+O')
        await asks(`2-loose-key-${round}`)
      })
      await step(`Shift+click in a chat without a project, ${round}`, async () => {
        await open('A loose chat')
        await create.click({ modifiers: ['Shift'] })
        await asks(`3-loose-shift-${round}`)
      })
    }
    await step('the key over the question: the project one came from', async () => {
      await open('Dark map tiles')
      await create.click()
      await expect(list).toBeFocused()
      await page.keyboard.press('Alt+Shift+O')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(editor).toBeFocused()
      await expect(page.locator('[data-chat-session-id]').first()).toContainText('weather-app')
      await picture('4-over-the-question')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
