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
    await step('here: in the project of the open chat', async () => {
      await open('Dark map tiles')
      await page.keyboard.press('Alt+Shift+O')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(editor).toBeFocused()
      await picture('1-here')
      say('strip', (await page.locator('[data-chat-session-id]').first().innerText()).replace(/\s+/g, ' ').slice(-160))
    })
    await step('without a project, what is written stays', async () => {
      await page.keyboard.type('half a sentence')
      await page.keyboard.press('Alt+Shift+N')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(editor).toBeFocused()
      await expect(editor).toContainText('half a sentence')
      await picture('2-without')
      say('strip', (await page.locator('[data-chat-session-id]').first().innerText()).replace(/\s+/g, ' ').slice(-160))
    })
    await step('over an open palette and over the question', async () => {
      await page.keyboard.press('Control+K')
      await expect(field).toBeFocused()
      await page.keyboard.press('Alt+Shift+N')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(editor).toBeFocused()
      await open('Webhook retries')
      await create.click()
      await expect(list).toBeFocused()
      await page.keyboard.press('Alt+Shift+N')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(editor).toBeFocused()
    })
    await step('Shift+click on New, and its tooltip', async () => {
      await open('Search in archived notes')
      await create.hover()
      await page.waitForTimeout(700)
      await picture('3-tooltip')
      await create.click({ modifiers: ['Shift'] })
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await picture('4-shift-click')
      say('strip', (await page.locator('[data-chat-session-id]').first().innerText()).replace(/\s+/g, ' ').slice(-160))
    })
    await step('both in the palette, with their keys', async () => {
      await open('Webhook retries')
      await page.keyboard.press('Control+K')
      await page.keyboard.type('new chat')
      await expect(page.getByRole('dialog').getByText('New chat in shop')).toBeVisible()
      await expect(page.getByRole('dialog').getByText('New chat without a project')).toBeVisible()
      await picture('5-palette')
      await page.keyboard.press('Escape')
    })
    const row = page.locator('nav[aria-label="Chat actions"]')
    const buttons = async () => row.locator('button').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return [b.getAttribute('aria-label'), Math.round(r.x), Math.round(r.width), b.contains(top)] }))
    await step('the narrowest list', async () => {
      const bar = await page.getByRole('separator', { name: /resize/i }).first().boundingBox()
      if (!bar) throw new Error('no bar')
      await page.mouse.move(bar.x + bar.width / 2, 400)
      await page.mouse.down()
      await page.mouse.move(60, 400, { steps: 8 })
      await page.mouse.up()
      say('width', (await row.boundingBox())?.width, await buttons())
      await picture('6-narrow')
      expect((await buttons()).every((b) => b[3])).toBe(true)
      expect(await row.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
    })
    await step('a panel on the right', async () => {
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /^close/i }).filter({ visible: true }).last().click()
      await picture('7-one-panel')
      await page.locator('body').click({ position: { x: 640, y: 10 } })
      await page.keyboard.press('Alt+BracketLeft')
      await page.waitForTimeout(800)
      say('buttons', await buttons())
      await picture('8-right')
      const box = await row.boundingBox()
      expect(box && box.x > 640).toBe(true)
      expect((await buttons()).every((b) => b[3])).toBe(true)
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
