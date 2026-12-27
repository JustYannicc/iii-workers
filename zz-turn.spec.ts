import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 15_000 })
test.setTimeout(600_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const HOME = '/home/ada'
const REGEX = `${HOME}/scratch/regex`
type Json = Record<string, unknown>

test('a chat becomes a project, in a running console', async ({ page, stack }) => {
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
  const chat = (id: string, title: string, root: string, more: Json = {}) =>
    call('session::ensure', { session_id: id, title, metadata: { surface: 'console', title_manual: true, project_id: 'none', fs_scope: { root }, ...more } })
  const projectOf = async (id: string) =>
    ((await call('session::get', { session_id: id })).meta as { metadata: Json }).metadata.project_id
  type Project = { id: string; name: string; folders: string[] }
  const projects = async () => (await call('harness::projects::list', { version: 2 })).projects as Project[]
  const row = (title: string) => page.getByRole('button', { name: `open ${title}`, exact: true })
  const menu = async (title: string) => {
    await row(title).hover()
    await page.getByRole('button', { name: `more actions for ${title}`, exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Conversation details' })).toBeVisible()
  }
  const item = page.getByRole('menuitem', { name: 'Turn into project' })

  try {
    await expect.poll(() => call('shell::workspace::validate', { path: HOME }).then(() => true, () => false), { timeout: 60_000 }).toBe(true)
    const shared = (await call('harness::filesystem::info')).default_root as string
    say('shared folder', typeof shared)
    await chat('c-regex', 'Regex for log lines', REGEX)
    await chat('c-dates', 'Dates in the same folder', REGEX)
    await chat('c-deeper', 'One folder further down', `${REGEX}/deeper`)
    await chat('c-shared', 'Quick question', shared)
    await chat('c-moved', 'Moved meanwhile', `${HOME}/scratch`)
    await page.goto(stack.consoleUrl)
    await expect(row('Regex for log lines')).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(2_000)
    await picture('1-before')

    await step('1 not for the folder all chats share', async () => {
      await menu('Quick question')
      await expect(item).toHaveCount(0)
      await page.keyboard.press('Escape')
    })
    await step('2 one click, with no project there yet', async () => {
      expect(await projects()).toEqual([])
      await menu('Regex for log lines')
      await expect(item).toBeVisible()
      await picture('2-menu')
      await item.click()
      await expect.poll(async () => (await projects()).map((p) => [p.name, p.folders]), { timeout: 20_000 }).toEqual([['Regex for log lines', [REGEX]]])
      const [made] = await projects()
      await expect.poll(() => projectOf('c-regex'), { timeout: 20_000 }).toBe(made.id)
      expect(await projectOf('c-dates')).toBe(made.id)
      expect(await projectOf('c-deeper')).toBe('none')
      expect(await projectOf('c-shared')).toBe('none')
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await page.waitForTimeout(1_200)
      await picture('3-after')
    })
    await step('3 it is gone from the menu, and there for the folder below', async () => {
      await menu('Dates in the same folder')
      await expect(item).toHaveCount(0)
      await page.keyboard.press('Escape')
      await menu('One folder further down')
      await expect(item).toBeVisible()
      await page.keyboard.press('Escape')
    })
    await step('4 a failure says why, and the second try works', async () => {
      const at = (root: string) => call('session::patch-meta', { session_id: 'c-moved', set: { fs_scope: { root } } })
      await at(shared)
      await menu('Moved meanwhile')
      await item.click()
      await expect(page.getByRole('alertdialog')).toContainText('no folder of its own any more')
      await page.waitForTimeout(500)
      await picture('4-failure')
      expect(await projects()).toHaveLength(1)
      await at(`${HOME}/scratch`)
      await page.getByRole('button', { name: 'Retry turn into project' }).click()
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await expect.poll(async () => (await projects()).length).toBe(2)
    })
    await step('5 on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await page.waitForTimeout(3_000)
      if (!(await row('One folder further down').isVisible())) await page.getByRole('button', { name: /chats|back|list/i }).first().click()
      await menu('One folder further down')
      await expect(item).toBeVisible()
      await picture('5-phone')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
