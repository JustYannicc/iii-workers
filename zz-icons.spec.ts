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

test('a project gets an icon, in a running console', async ({ page, stack }) => {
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
  const iconOf = async (name: string) => (await projects()).projects.find((p) => p.name === name)?.icon
  const picker = page.getByRole('dialog', { name: 'Choose project icon' })
  const openPicker = async (name: string) => {
    await page.getByText(name, { exact: true }).first().hover()
    await page.getByRole('button', { name: `more actions for project ${name}` }).click()
    await page.getByRole('menuitem', { name: 'Edit project' }).click()
    await page.getByRole('button', { name: 'Choose icon' }).click()
    await expect(picker).toBeVisible()
  }
  const kind = (label: string) => picker.getByRole('radio', { name: label }).or(picker.getByText(label, { exact: true })).first().click()
  const keep = async () => {
    await picker.getByRole('button', { name: 'Use icon' }).click()
    await expect(picker).toBeHidden()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  const drawn = (what: string) => page.locator(`[data-project-icon="${what}"]`).first()
  // A logo as many are: a viewBox and no size, with see-through corners.
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><script>document.title="ran"</script><circle cx="300" cy="300" r="280" fill="#0d9488"/><path d="M180 320l80 80 170-200" stroke="white" stroke-width="50" fill="none"/></svg>'

  try {
    const colors = { web: 'teal', notes: 'amber', garden: 'matcha' } as Record<string, string>
    for (const name of Object.keys(colors)) {
      await call('harness::projects::create', { name, color: colors[name], folders: [`${HOME}/${name}`] })
      await call('session::ensure', { session_id: `c-${name}`, title: `A chat in ${name}`, metadata: { surface: 'console', title_manual: true, fs_scope: { root: `${HOME}/${name}` }, project_id: (await projects()).projects.find((p) => p.name === name)?.id } })
    }
    say('kinds', (await projects()).icon_kinds)
    await page.goto(stack.consoleUrl)
    await expect(page.getByRole('button', { name: 'open A chat in web', exact: true })).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(2_000)
    await picture('1-before')

    await step('1 an emoji', async () => {
      await openPicker('web')
      await kind('Emoji')
      await picker.getByRole('button', { name: 'Unicorn' }).click()
      await page.waitForTimeout(400)
      await picture('2-emoji')
      await keep()
      await expect(drawn('emoji')).toBeVisible()
      expect(await iconOf('web')).toEqual({ kind: 'emoji', emoji: '\u{1F984}' })
    })
    await step('2 a symbol in the colour of the project', async () => {
      await openPicker('notes')
      await picker.getByLabel('Search symbols').fill('git br')
      await picker.getByRole('button', { name: 'Git Branch' }).click()
      await page.waitForTimeout(400)
      await picture('3-symbol')
      await picker.getByLabel('Search symbols').fill('')
      await picture('4-all-symbols')
      await keep()
      await expect(drawn('symbol')).toBeVisible()
      expect(await iconOf('notes')).toEqual({ kind: 'symbol', name: 'git-branch' })
    })
    await step('3 a picture, from an SVG, kept as pixels', async () => {
      await openPicker('garden')
      await kind('Picture')
      await picker.getByLabel('Picture file').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('no picture') })
      await expect(picker.getByRole('alert')).toBeVisible()
      await picture('5-unreadable')
      await picker.getByLabel('Picture file').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG) })
      await expect(picker.locator('img')).toBeVisible()
      await page.waitForTimeout(400)
      await picture('6-picture')
      await keep()
      await expect(drawn('picture')).toBeVisible()
      expect(Object.keys((await iconOf('garden')) ?? {}).sort()).toEqual(['kind', 'version'])
      const id = (await projects()).projects.find((p) => p.name === 'garden')?.id
      const data = (await call('harness::projects::icon', { id })).data as string
      say('stored', data.slice(0, 30), data.length)
      expect(data).toMatch(/^data:image\/(png|webp|jpeg);base64,/)
      expect(await page.title()).not.toBe('ran')
    })
    await step('4 the three after a reload, light and dark', async () => {
      await page.reload()
      for (const what of ['emoji', 'symbol', 'picture']) await expect(drawn(what)).toBeVisible({ timeout: 20_000 })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
        await page.waitForTimeout(600)
        await picture(`7-${theme}`)
      }
    })
    await step('5 only the colour again', async () => {
      await page.getByText('web', { exact: true }).first().hover()
      await page.getByRole('button', { name: 'more actions for project web' }).click()
      await page.getByRole('menuitem', { name: 'Edit project' }).click()
      await picture('8-edit-project')
      await page.getByRole('button', { name: 'Only the colour' }).click()
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(await iconOf('web')).toBeUndefined()
      await expect(drawn('emoji')).toHaveCount(0)
    })
    await step('6 the picker on a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await page.waitForTimeout(3_000)
      const menu = page.getByRole('button', { name: 'more actions for project notes' })
      if (!(await menu.isVisible())) await page.getByRole('button', { name: /chats|back|list/i }).first().click()
      await picture('9-phone-list')
      await menu.click()
      await page.getByRole('menuitem', { name: 'Edit project' }).click()
      await page.getByRole('button', { name: 'Choose icon' }).click()
      await expect(picker).toBeVisible()
      await page.waitForTimeout(500)
      await picture('10-phone-picker')
      // A short screen: the buttons stay in sight.
      await page.setViewportSize({ width: 375, height: 550 })
      await expect(picker.getByRole('button', { name: 'Use icon' })).toBeInViewport({ ratio: 1 })
      await expect(picker.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 })
      await picture('11-short-phone')
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
  } finally {
    ide.kill()
  }
})
