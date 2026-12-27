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

test('the top of the chat list and New', async ({ page, stack }) => {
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
    await picture('1-desktop-list')
    await step('New', async () => {
      await create.click()
      if (NEW) await expect(list).toBeFocused()
      await picture('2-desktop-new')
    })
    if (NEW) {
      await step('typing filters', async () => {
        await page.keyboard.type('wea')
        await expect.poll(async () => (await seen())[0]).toContain('weather-app')
        await picture('3-desktop-typed')
        for (const _ of 'wea') await page.keyboard.press('Backspace')
        await expect(list).toBeFocused()
      })
      await step('Backspace leads to the whole palette', async () => {
        await page.keyboard.press('Backspace')
        await expect(list).toHaveCount(0)
        await expect(field).toBeFocused()
        await picture('4-desktop-back')
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
      })
      await step('a number takes a project', async () => {
        await create.click()
        await expect(list).toBeFocused()
        const second = (await seen())[1]
        await page.keyboard.press('Alt+2')
        await expect(list).toHaveCount(0)
        say('took', second)
        await expect(page.locator('.composer-shell [contenteditable="true"]').first()).toBeFocused()
        await picture('5-desktop-taken')
      })
      await step('Add project and back', async () => {
        await create.click()
        await page.getByRole('option', { name: /Add project/ }).click()
        await expect(page.getByRole('combobox', { name: /Add project/i })).toBeVisible()
        await picture('6-desktop-add-project')
        await page.keyboard.press('Escape')
        await expect(list).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
      })
      await step('the view options end with the list actions', async () => {
        await page.getByRole('button', { name: 'Chat view options' }).click()
        await expect(page.getByRole('menuitem', { name: /Add project/ })).toBeVisible()
        await picture('7-desktop-menu')
        await page.keyboard.press('Escape')
      })
      await step('the ways to add a project are found, in the list and in the palette', async () => {
        await create.click()
        await expect(list).toBeFocused()
        await page.keyboard.type('git')
        await expect.poll(async () => (await seen()).join('|')).toContain('GitHub repository')
        await picture('15-desktop-new-git')
        for (const _ of 'git') await page.keyboard.press('Backspace')
        await page.keyboard.press('Backspace')
        await page.keyboard.type('browse')
        await expect(page.getByRole('dialog').getByText('Add project: Local folder')).toBeVisible()
        await picture('16-desktop-search-browse')
        await page.keyboard.press('Escape')
      })
      await step('a project is found, and a chat starts in it', async () => {
        await page.getByRole('button', { name: 'Search and commands' }).first().click()
        await page.keyboard.type('weather')
        await expect(page.getByRole('dialog').getByText('~/weather-app').or(page.getByRole('dialog').getByText('/home/ada/weather-app')).first()).toBeVisible()
        await picture('13-desktop-project')
        await page.keyboard.press('Enter')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await picture('14-desktop-project-chat')
      })
      await step('a setting is found, and opens at its row', async () => {
        await page.getByRole('button', { name: 'Search and commands' }).first().click()
        await page.keyboard.type('interface theme')
        await expect(page.getByText('System matches your device.').first()).toBeVisible()
        await picture('11-desktop-setting')
        await page.keyboard.press('Enter')
        await expect(page.locator('#settings-general-theme')).toBeInViewport()
        await picture('12-desktop-settings-open')
        await page.goto(stack.consoleUrl)
        await expect(create).toBeVisible()
      })
      await step('the narrowest list', async () => {
        const row = page.locator('nav[aria-label="Chat actions"]')
        const box = await row.boundingBox()
        say('row', box)
        expect((await row.evaluate((e) => e.scrollWidth - e.clientWidth))).toBeLessThanOrEqual(0)
      })
    }
    await step('phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      const row = page.getByRole('button', { name: 'open Webhook retries', exact: true })
      await page.waitForTimeout(2_500)
      if (!(await row.isVisible())) await page.getByRole('button', { name: /show chats|chats|back/i }).first().click()
      await expect(row).toBeVisible()
      await picture('8-phone-list')
      await create.click()
      if (NEW) await expect(list).toBeVisible()
      await picture('9-phone-new')
      if (NEW) {
        await page.getByRole('button', { name: 'Back to search' }).click()
        await expect(field).toBeVisible()
        await picture('10-phone-back')
      }
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
