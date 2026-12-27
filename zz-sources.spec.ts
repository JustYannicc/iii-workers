import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 15_000 })
test.setTimeout(600_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const HOME = '/home/ada'
type Json = Record<string, unknown>

test('every source is there, in a running console', async ({ page, stack }) => {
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
  const palette = page.getByRole('dialog', { name: 'Add project' })
  const field = palette.getByRole('combobox')
  const row = (name: string | RegExp) => palette.getByRole('option').filter({ hasText: name }).first()
  const SOURCES = ['New project', 'Local folder', 'Git URL', 'GitHub repository', 'GitLab repository']
  const open = async () => {
    await page.getByRole('button', { name: /Add project/ }).first().click()
    await expect(row('Git URL')).toBeVisible()
  }
  // Back from the page is the whole palette, which closes with one more.
  const close = async () => {
    for (let i = 0; i < 6 && (await page.getByRole('dialog').count()) > 0; i++) {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }

  try {
    await expect.poll(() => call('shell::workspace::validate', { path: HOME }).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
    await call('harness::chat-settings::set', { patch: { projects_folder: `${HOME}/projects` } })
    await page.goto(stack.consoleUrl)
    await expect(page.getByLabel('message composer')).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(4_000)

    await step('1 all five, without a worker for any service', async () => {
      await open()
      await page.waitForTimeout(1_500)
      for (const name of SOURCES) await expect(row(name)).toBeVisible()
      say('rows', await palette.getByRole('option').allInnerTexts())
      await picture('1-sources')
      await field.fill('git')
      await page.waitForTimeout(400)
      await picture('2-git-typed')
      await close()
    })
    for (const [service, host] of [['GitHub', 'github.com'], ['GitLab', 'gitlab.com']]) {
      await step(`2 ${service}: a name becomes its address`, async () => {
        await open()
        await row(`${service} repository`).click()
        await field.fill('acme')
        await field.press('Enter')
        await page.waitForTimeout(600)
        await picture(`3-${service}-incomplete`)
        await field.fill(service === 'GitLab' ? 'acme/tools/web' : 'acme/web')
        await field.press('Enter')
        await expect(field).toHaveValue(/projects\/web$/)
        await expect(palette).toContainText(host)
        await picture(`4-${service}-destination`)
        await close()
      })
    }
    await step('3 on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await page.waitForTimeout(3_000)
      const add = page.getByRole('button', { name: /Add project/ }).first()
      if (!(await add.isVisible())) await page.getByRole('button', { name: /chats|back|list/i }).first().click()
      await open()
      for (const name of SOURCES) await expect(row(name)).toBeVisible()
      await page.waitForTimeout(800)
      await picture('5-phone')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
