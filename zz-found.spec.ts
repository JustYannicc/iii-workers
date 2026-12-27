import { spawn } from 'node:child_process'
import { mkdirSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 15_000 })
test.setTimeout(600_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const HOME = '/home/ada'
type Json = Record<string, unknown>

test('a project shows its own icon, in a running console', async ({ page, stack }) => {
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
  type Project = { id: string; name: string; icon?: Json }
  const projects = async () => (await call('harness::projects::list', { version: 2 })) as { projects: Project[]; icon_kinds?: string[] }
  const svg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inside}</svg>`
  writeFileSync(`${HOME}/web/public/favicon.svg`, svg('<circle cx="12" cy="12" r="11" fill="#7c3aed"/><path d="M7 12l4 4 6-8" stroke="#fff" stroke-width="2.5" fill="none"/>'))
  writeFileSync(`${HOME}/docs/static/favicon.svg`, svg('<rect x="2" y="2" width="20" height="20" rx="5" fill="#ea580c"/><path d="M7 8h10M7 12h10M7 16h6" stroke="#fff" stroke-width="2"/>'))
  // One colour, as many logos are.
  writeFileSync(`${HOME}/dark/favicon.svg`, svg('<path d="M12 2l10 18H2z" fill="#000"/>'))
  // Not taken: it wants to run something.
  writeFileSync(`${HOME}/trick/favicon.svg`, svg('<script>document.title="ran"</script><circle cx="12" cy="12" r="11" fill="red"/>'))

  try {
    await expect.poll(() => call('shell::workspace::validate', { path: HOME }).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
    const all: [string, string, string][] = [['Online shop', 'blue', 'web'], ['Docs', 'amber', 'docs'], ['Garden plans', 'matcha', 'garden'], ['Night mode', 'orchid', 'dark'], ['Trick', 'titanium', 'trick']]
    for (const [name, color, folder] of all) {
      await call('harness::projects::create', { name, color, folders: [`${HOME}/${folder}`] })
      const id = (await projects()).projects.find((p) => p.name === name)?.id
      await call('session::ensure', { session_id: `c-${folder}`, title: `A chat in ${folder}`, metadata: { surface: 'console', title_manual: true, fs_scope: { root: `${HOME}/${folder}` }, project_id: id } })
    }
    say('kinds', (await projects()).icon_kinds)
    for (const folder of ['web', 'docs', 'garden', 'dark', 'trick']) {
      const got = await call('shell::workspace::icon', { folders: [`${HOME}/${folder}`] })
      say(folder, got.path, got.version, String(got.data ?? '').slice(0, 24))
    }
    await page.goto(stack.consoleUrl)
    await expect(page.getByRole('button', { name: 'open A chat in web', exact: true })).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(3_000)

    await step('1 the repository, else letters', async () => {
      await picture('1-list')
      expect(await page.locator('[data-project-icon="picture"]').count()).toBeGreaterThanOrEqual(3)
      await expect(page.locator('[data-project-icon="letters"]').filter({ hasText: 'GP' }).first()).toBeVisible()
      await expect(page.locator('[data-project-icon="letters"]').filter({ hasText: 'TK' }).first()).toBeVisible()
      expect(await page.title()).not.toBe('ran')
    })
    await step('2 light and dark', async () => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
        await page.waitForTimeout(600)
        await picture(`2-${theme}`)
      }
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    })
    const edit = async (name: string) => {
      await page.getByRole('button', { name: `more actions for project ${name}` }).click()
      await page.getByRole('menuitem', { name: 'Edit project' }).click()
      await page.waitForTimeout(500)
    }
    await step('3 letters of the person, then only the colour, then automatic', async () => {
      await page.getByText('Garden plans', { exact: true }).first().hover()
      await edit('Garden plans')
      await picture('3-edit-project')
      await page.getByRole('button', { name: 'Choose icon' }).click()
      await page.getByRole('dialog', { name: 'Choose project icon' }).getByText('Letters', { exact: true }).click()
      await page.waitForTimeout(400)
      await picture('4-letters')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Only the colour' }).click()
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect((await projects()).projects.find((p) => p.name === 'Garden plans')?.icon).toEqual({ kind: 'folder' })
      await picture('5-only-the-colour')
      await page.getByText('Garden plans', { exact: true }).first().hover()
      await edit('Garden plans')
      await page.getByRole('button', { name: 'Automatic' }).click()
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect((await projects()).projects.find((p) => p.name === 'Garden plans')?.icon).toBeUndefined()
    })
    await step('4 on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await page.waitForTimeout(3_500)
      const chat = page.getByRole('button', { name: 'open A chat in web', exact: true })
      if (!(await chat.isVisible())) await page.getByRole('button', { name: /chats|back|list/i }).first().click()
      await page.waitForTimeout(1_000)
      await picture('6-phone')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
