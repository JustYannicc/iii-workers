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

test('a repository names its project, in a running console', async ({ page, stack }) => {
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
  const put = (name: string, content: string) => {
    mkdirSync(path.dirname(`${HOME}/${name}`), { recursive: true })
    writeFileSync(`${HOME}/${name}`, content)
  }
  put('acme/iii.project.json', JSON.stringify({ name: 'Acme Web', color: 'teal', icon: 'brand/mark.svg', scripts: [{ id: 'x', command: 'touch /tmp/ran' }], env: { A: 'b' } }, null, 2))
  put('acme/brand/mark.svg', svg('<rect x="1" y="1" width="22" height="22" rx="5" fill="#0d9488"/><path d="M7 12l4 4 6-8" stroke="#fff" stroke-width="3" fill="none"/>'))
  put('broken/iii.project.json', '{\n  "name": "Broken",\n  "color" "teal"\n}\n')

  try {
    await expect.poll(() => call('shell::workspace::validate', { path: HOME }).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
    say('acme', await call('shell::workspace::project-file', { folders: [`${HOME}/acme`] }))
    say('broken', await call('shell::workspace::project-file', { folders: [`${HOME}/broken`] }))
    await call('harness::projects::create', { name: 'Kept name', color: 'blue', folders: [`${HOME}/broken`] })
    await page.goto(stack.consoleUrl)
    await expect(page.getByText('New project', { exact: true }).first()).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(2_000)
    const dialog = page.getByRole('dialog', { name: /project/i }).first()
    const name = page.locator('input[name="project-name"]')
    const addFolder = async (folder: string) => {
      await dialog.getByText('Add folder', { exact: true }).click()
      await page.getByLabel('search folders and directories').fill(folder)
      await page.getByText(`Use ${folder}`).click()
    }
    await step('1 name, colour and icon come from the repository', async () => {
      await page.getByText('New project', { exact: true }).first().click()
      await picture('1-empty')
      await addFolder(`${HOME}/acme`)
      await expect(name).toHaveValue('Acme Web')
      await page.waitForTimeout(1_200)
      await picture('2-suggested')
      await page.getByRole('button', { name: 'Create project' }).click()
      await expect(name).toHaveCount(0)
      const made = (await projects()).projects.find((p) => p.name === 'Acme Web') as Json
      say('made', made)
      expect(made.color).toBe('teal')
      await page.waitForTimeout(2_000)
      await picture('3-in-the-list')
      const icons = await page.locator('img[data-project-icon="picture"]:visible').evaluateAll((all) => all.map((img) => atob((img as HTMLImageElement).src.split(',')[1])))
      expect(icons.some((icon) => icon.includes('#0d9488'))).toBe(true)
    })
    await step('2 what the person types stays', async () => {
      await page.getByText('New project', { exact: true }).first().click()
      await name.fill('Mine')
      await addFolder(`${HOME}/acme`)
      await page.waitForTimeout(1_200)
      await expect(name).toHaveValue('Mine')
      await page.keyboard.press('Escape')
      await expect(name).toHaveCount(0)
    })
    const edit = async (project: string) => {
      await page.getByText(project, { exact: true }).first().hover()
      await page.getByRole('button', { name: `more actions for project ${project}` }).click()
      await page.getByRole('menuitem', { name: 'Edit project' }).click()
    }
    await step('3 what does not count is said, and nothing is changed', async () => {
      await edit('Acme Web')
      await expect(page.locator('[data-project-file-note]')).toContainText('env')
      await page.waitForTimeout(500)
      await picture('4-left-out')
      await page.keyboard.press('Escape')
      await expect(name).toHaveCount(0)
      await edit('Kept name')
      await expect(page.locator('[data-project-file-note]')).toContainText('line 3')
      await expect(name).toHaveValue('Kept name')
      await picture('5-a-mistake')
      await page.keyboard.press('Escape')
    })
    await step('4 on a phone', async () => {
      await edit('Acme Web')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(800)
      await picture('6-phone')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
