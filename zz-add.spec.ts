import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 820 }, actionTimeout: 20_000 })
test.setTimeout(900_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
// Made up: shown as "~/projects".
const HOME = '/home/ada'
const PROJECTS = `${HOME}/projects`
type Json = Record<string, unknown>

test('a project from an address, a name and a folder, in a running console', async ({ page, stack }) => {
  page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  page.on('console', (message) => message.type() === 'error' && console.log('TRY CONSOLE', message.text().slice(0, 400)))
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${name}.png` })
  const text = readFileSync(path.join(REPO, 'ide/config.yaml'), 'utf8')
  const config = path.join(PICS, 'ide.yaml')
  // GitHub's machines have less than the 10 GB that stay free by default.
  writeFileSync(config, /keep_free_mb:\s*\d+/.test(text) ? text.replace(/keep_free_mb:\s*\d+/, 'keep_free_mb: 300') : `${text}\nworktrees:\n  keep_free_mb: 300\n`)
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  const ide = spawn(path.join(BIN, 'ide'), ['--config', config, '--url', stack.ready.engine_url], { cwd: HOME, env: { ...process.env, HOME }, stdio: ['ignore', log, log] })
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
      await page.waitForTimeout(300)
    }
    throw new Error(`never: ${what} (${JSON.stringify(last)})`)
  }
  type Project = { id: string; name: string; folders: string[]; clone?: { state: string; stage?: string; percent?: number } }
  const projects = async () => ((await call('harness::projects::list', { version: 2 })).projects ?? []) as Project[]
  const named = async (name: string) => (await projects()).find((p) => p.name === name)

  // The messages in the corner are dialogs too.
  const palette = page.getByRole('dialog', { name: 'Add project' })
  const field = palette.getByRole('combobox')
  const row = (name: string | RegExp) => palette.getByRole('option').filter({ hasText: name }).first()
  const composer = page.getByLabel('message composer')
  const openScreen = async () => {
    await page.getByRole('button', { name: /Add project/ }).first().click()
    await expect(row('Git URL')).toBeVisible()
  }

  try {
    await until('the IDE worker', async () => (await call('shell::exec', { command: 'git', args: ['--version'], cwd: HOME })).exit_code === 0)
    say('setting', await call('harness::chat-settings::set', { patch: { projects_folder: PROJECTS } }))
    await page.waitForTimeout(6_000)
    await page.goto(stack.consoleUrl)
    try {
      await expect(composer).toBeVisible()
    } catch (error) {
      await page.screenshot({ path: `${PICS}/start-failed.png` }).catch(() => undefined)
      console.log('TRY START', page.url(), (await page.locator('body').innerText().catch(() => '?')).slice(0, 1500))
      console.log('TRY START HTML', (await page.locator('body').innerHTML().catch(() => '?')).replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, '').slice(0, 3000))
      throw error
    }
    await page.waitForTimeout(2_000)
    await picture('0-start')

    await step('1 the sources', async () => {
      await openScreen()
      await expect(row('New project')).toBeVisible()
      await expect(row('Local folder')).toBeVisible()
      await picture('1-sources')
    })
    await step('2 an address that is refused keeps what was typed', async () => {
      await row('Git URL').click()
      await field.fill('http://git.acme.test/acme/web')
      await field.press('Enter')
      await page.waitForTimeout(1_500)
      if ((await field.inputValue()) !== 'http://git.acme.test/acme/web') await field.press('Control+Enter')
      await page.waitForTimeout(1_500)
      await picture('2-refused')
      say('field after the refusal', await field.inputValue())
      expect(await projects()).toEqual([])
    })
    await step('3 the address, then the folder', async () => {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      if (!(await palette.isVisible())) await openScreen()
      if (await row('Git URL').isVisible()) await row('Git URL').click()
      await field.fill('https://git.acme.test/acme/web')
      await field.press('Enter')
      await expect(field).toHaveValue(/projects\/web$/)
      await expect(page.getByText('Clone failed')).toHaveCount(0)
      await picture('3-destination')
    })
    await step('4 the project is there at once, with its progress', async () => {
      await field.press('Control+Enter')
      await expect(palette).toBeHidden({ timeout: 20_000 })
      const project = await until('the project', () => named('web'), 20_000)
      say('project', project)
      expect(project.clone).toBeTruthy()
      await expect(page.getByText('Cloning web').first()).toBeVisible({ timeout: 20_000 })
      await until('some percent', async () => ((await named('web'))?.clone?.percent ?? 0) > 5, 60_000)
      await picture('4-cloning')
      expect(existsSync(`${PROJECTS}/web/.git`)).toBe(false)
    })
    await step('5 what is written stays over a reload, and is not sent', async () => {
      await composer.click()
      await composer.pressSequentially('Explain this repository')
      await composer.press('Enter')
      await page.waitForTimeout(800)
      await expect(composer).toContainText('Explain this repository')
      await page.reload()
      await expect(composer).toContainText('Explain this repository', { timeout: 30_000 })
      await expect(page.getByText('Cloning web').first()).toBeVisible({ timeout: 20_000 })
      // The chat is still in the project, and waits for it.
      await expect(page.getByText('Choose folder')).toHaveCount(0, { timeout: 20_000 })
      await expect(page.getByRole('button', { name: 'send message' })).toBeDisabled()
      await picture('5-after-a-reload')
    })
    await step('6 cancel leaves nothing, retry brings it in', async () => {
      await page.getByRole('button', { name: 'Cancel', exact: true }).first().click()
      await expect(page.getByText('Cancelled cloning web').first()).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(1_000)
      await picture('6-cancelled')
      say('left', execFileSync('ls', ['-A', PROJECTS], { encoding: 'utf8' }).trim())
      await page.getByRole('button', { name: 'Retry', exact: true }).first().click()
      await until('the clone', () => existsSync(`${PROJECTS}/web/README.md`), 120_000)
      await until('done', async () => !(await named('web'))?.clone, 30_000)
      await expect(page.getByText(/Cloning web|Cancelled cloning/)).toHaveCount(0, { timeout: 30_000 })
      await page.waitForTimeout(500)
      await picture('7-cloned')
      say('commits', execFileSync('git', ['-C', `${PROJECTS}/web`, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim())
      await expect(composer).toContainText('Explain this repository')
    })
    await step('7 a new project from a name', async () => {
      await page.keyboard.press('Control+o')
      await page.waitForTimeout(500)
      if (!(await palette.isVisible())) {
        say('Ctrl+O did not open it')
        await openScreen()
      }
      await row('New project').click()
      await field.fill('Reading list')
      await page.waitForTimeout(400)
      await picture('8-new-project')
      await field.press('Enter')
      await until('the folder', () => existsSync(`${PROJECTS}/reading-list/README.md`), 60_000)
      await expect(palette).toBeHidden({ timeout: 20_000 })
      await page.waitForTimeout(1_000)
      await picture('9-created')
      say('log', execFileSync('git', ['-C', `${PROJECTS}/reading-list`, 'log', '--format=%an %s'], { encoding: 'utf8' }).trim())
    })
    await step('8 a folder that is there', async () => {
      mkdirSync(`${PROJECTS}/garden/plans`, { recursive: true })
      await openScreen()
      await row('Local folder').click()
      await expect(row('garden')).toBeVisible({ timeout: 20_000 })
      await picture('10-browse')
      await field.fill(`${PROJECTS}/garden`)
      await field.press('Control+Enter')
      await until('the project', () => named('garden'), 20_000)
      await expect(palette).toBeHidden({ timeout: 20_000 })
      await page.waitForTimeout(800)
      await picture('11-three-projects')
    })
    await step('9 the same repository again', async () => {
      await openScreen()
      await row('Git URL').click()
      await field.fill('https://git.acme.test/acme/web')
      await field.press('Enter')
      await page.waitForTimeout(1_200)
      await field.press('Control+Enter')
      await page.waitForTimeout(2_500)
      await picture('12-again')
      say('projects', (await projects()).map((p) => p.name))
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    })
    await step('10 on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await page.waitForTimeout(2_500)
      await picture('13-phone')
      const add = page.getByRole('button', { name: /Add project/ }).first()
      if (!(await add.isVisible())) await page.getByRole('button', { name: /chats|back|list/i }).first().click()
      await add.click()
      await expect(row('Git URL')).toBeVisible()
      await picture('14-phone-sources')
      await row('Git URL').click()
      await field.fill('https://git.acme.test/acme/web')
      await picture('15-phone-address')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
