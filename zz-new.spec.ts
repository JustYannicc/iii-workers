import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
import { expect, type HarnessStack, openSession, test } from './harness-stack'
import { startReady } from './zz-start'

test.use({ scenario: 'console-streamed-text', actionTimeout: 20_000 })
test.setTimeout(420_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
const NEW = process.env.TRY_KIND === 'new'
const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))

/** The stack with a folder worker, a model and one project "shop"; the page is on an empty new chat. */
async function start(page: Page, stack: HarnessStack) {
  page.on('pageerror', (error) => say('PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
  mkdirSync(PICS, { recursive: true })
  const dir = realpathSync(mkdtempSync('/tmp/new-'))
  const shop = path.join(dir, 'shop')
  mkdirSync(shop)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd: shop })
  git('init', '-q', '-b', 'main')
  writeFileSync(path.join(shop, 'app.txt'), 'one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'Begin')
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: dir, stdio: ['ignore', log, log] })
  const { model } = stack.ready
  const router = registerWorker(stack.ready.engine_url)
  router.registerFunction('router::provider::list', async () => ({
    providers: [{ id: model.provider, available: true, configured: true, credential_env_var: null, default_model: model.id }],
  }))
  router.registerFunction(`provider::${model.provider}::refresh_models`, async () => ({}))
  await expect
    .poll(async () => ((await stack.invoke('shell::exec', { command: 'git', args: ['--version'], cwd: shop }).catch(() => ({}))) as { exit_code?: number }).exit_code, { timeout: 60_000 })
    .toBe(0)
  await stack.invoke('harness::projects::create', { name: 'Shop', color: 'teal', folders: [shop] })
  await stack.invoke('harness::folders::upsert', { path: shop })
  await page.waitForTimeout(5_000)
  await page.goto(stack.consoleUrl)
  await expect(page.getByLabel('message composer').first()).toBeVisible({ timeout: 45_000 })
  return shop
}

const steps = (page: Page, prefix: string) => {
  const failed: string[] = []
  const picture = (name: string) => page.screenshot({ path: `${PICS}/${prefix}-${name}.png` })
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', prefix, name)
    } catch (error) {
      failed.push(name)
      say('FAILED', prefix, name, String((error as Error).stack ?? error).slice(0, 1500))
      await picture(`failed-${failed.length}`).catch(() => undefined)
    }
  }
  return { failed, picture, step }
}

const top = async (page: Page) => Math.round((await page.locator('.composer-card').first().boundingBox())?.y ?? -1)

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('an empty chat, its project and its header', async ({ page, stack }) => {
    const shop = await start(page, stack)
    const { failed, picture, step } = steps(page, 'desktop')
    await startReady(page, stack, say, () => picture('no-model'))
    const traces = page.getByRole('region', { name: 'panel 2 of 2' })
    if (await traces.count()) await traces.getByRole('button', { name: 'close panel' }).click()
    await page.getByRole('button', { name: /^New chat/ }).first().click()
    await page.waitForTimeout(1_500)
    await picture('1-empty')
    if (!NEW) return

    const headline = page.locator('.chat-welcome-heading h1')
    const name = page.locator('.chat-welcome-heading h1 button')
    await step('header says nothing', async () => {
      // The harness's page is there, so its meter would be.
      const names = await page.evaluate(() => [...document.scripts].length)
      say('scripts', names, 'meters', await page.getByRole('progressbar').count())
      await expect(page.getByRole('progressbar', { name: 'context window usage' })).toHaveCount(0)
      await expect(page.locator('[data-chat-status-dot]')).toHaveCount(0)
    })
    await step('no project, then one', async () => {
      say('headline', await headline.innerText(), 'composer at', await top(page))
      await name.click()
      const list = page.getByRole('dialog', { name: 'Choose a folder' })
      await expect(list).toBeVisible()
      await picture('2-picker')
      await list.getByText('No project').first().click()
      await expect(headline).toContainText('What should we work on?')
      await picture('3-no-project')
      await name.click()
      await list.getByText('shop', { exact: true }).first().click()
      await expect(headline).toContainText('What should we build in')
      await expect(name).toHaveText('shop')
      expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true)
      say('focus after picking', await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160)))
      await picture('4-project')
      say('folder', shop)
    })
    await step('keys: down to a folder, Enter, and the focus is not lost', async () => {
      await name.focus()
      await page.keyboard.press('Enter')
      const list = page.getByRole('dialog', { name: 'Choose a folder' })
      await expect(list.getByRole('textbox')).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(list.getByRole('button', { name: 'No project' })).toBeFocused()
      await picture('4b-keys')
      await page.keyboard.press('Enter')
      await expect(headline).toContainText('What should we work on?')
      await name.click()
      await list.getByRole('textbox').fill('shop')
      await page.keyboard.press('Enter')
      await expect(headline).toContainText('What should we build in')
    })
    await step('or start without a project', async () => {
      const without = page.getByRole('button', { name: 'or start without a project' })
      await without.hover()
      await picture('4c-without')
      await without.click()
      await expect(headline).toContainText('What should we work on?')
      await expect(name).toBeFocused()
      await expect(without).toHaveCount(0)
      await name.click()
      await page.getByRole('dialog', { name: 'Choose a folder' }).getByText('shop', { exact: true }).first().click()
      await expect(headline).toContainText('What should we build in')
    })
    await step('the composer stays where it is', async () => {
      const before = await top(page)
      await page.getByRole('button', { name: 'Hide suggestions' }).click()
      await page.waitForTimeout(400)
      await picture('5-nothing-under-it')
      expect(Math.abs((await top(page)) - before)).toBeLessThan(2)
      say('composer', before, 'of 900')
    })
    await step('narrow, and low', async () => {
      await page.setViewportSize({ width: 900, height: 900 })
      await page.waitForTimeout(500)
      await picture('6-narrow')
      await page.setViewportSize({ width: 1440, height: 480 })
      await page.waitForTimeout(500)
      await picture('7-low')
      await page.setViewportSize({ width: 1440, height: 900 })
    })
    await step('light', async () => {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await page.waitForTimeout(300)
      await picture('8-light')
    })
    await step('a chat with an answer counts, and has no dot', async () => {
      await openSession(page, stack)
      const done = stack.waitForTurnCompleted()
      await stack.send()
      await done
      await expect(page.getByRole('progressbar', { name: 'context window usage' }).first()).toBeVisible()
      // The stack's scripted chat may end in a failure, and that has a dot.
      const word = await page.locator('span[role="status"].sr-only').first().innerText()
      say('status', word)
      await expect(page.locator('[data-chat-status-dot]')).toHaveCount(word === 'ready' ? 0 : 1)
      await picture('9-answered')
    })
    expect(failed).toEqual([])
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  test('an empty chat on a phone', async ({ page, stack }) => {
    await start(page, stack)
    const { failed, picture, step } = steps(page, 'phone')
    await page.waitForTimeout(6_000)
    await picture('1-empty')
    if (!NEW) return
    const name = page.locator('.chat-welcome-heading h1 button')
    await step('the name opens the picker', async () => {
      await name.tap()
      await expect(page.getByRole('dialog').getByText('No project').first()).toBeVisible()
      await page.waitForTimeout(500)
      await picture('2-picker')
      await page.getByRole('dialog').getByText('shop', { exact: true }).first().tap()
      await expect(page.locator('.chat-welcome-heading h1')).toContainText('What should we build?')
      await page.waitForTimeout(500)
      await picture('3-project')
    })
    await step('with the keyboard up', async () => {
      await page.setViewportSize({ width: 390, height: 470 })
      await page.waitForTimeout(500)
      await picture('4-keyboard')
      const box = await page.locator('.composer-card').first().boundingBox()
      expect((box?.y ?? 0) + (box?.height ?? 999)).toBeLessThanOrEqual(470)
    })
    expect(failed).toEqual([])
  })
})

test.describe('rows', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('what waits stands under the box: rows', async ({ page, stack }) => {
    const shop = await start(page, stack)
    const { failed, picture, step } = steps(page, 'rows')
    await startReady(page, stack, say, () => picture('no-model'))
    const made = async (title: string, status: string, reason?: string, kind?: string) => {
      const answer = (await stack.invoke('session::create', { title, ...(kind ? { kind } : {}) })) as { session_id?: string; meta?: { session_id: string } }
      const session_id = answer.session_id ?? answer.meta?.session_id
      say('made', title, answer)
      await stack.invoke('session::set-status', { session_id, status, ...(reason ? { reason } : {}) })
      await page.waitForTimeout(300)
      return session_id as string
    }
    await made('Nightly backup check', 'error', 'disk full', 'automation')
    await made('Move the shop to the new checkout', 'error', 'the model did not answer')
    const asks = await made('Which currency do refunds use?', 'done', 'awaiting answer')
    writeFileSync(path.join(shop, 'app.txt'), 'two\n')
    writeFileSync(path.join(shop, 'new.txt'), 'new\n')
    const traces = page.getByRole('region', { name: 'panel 2 of 2' })
    if (await traces.count()) await traces.getByRole('button', { name: 'close panel' }).click()
    await page.getByRole('button', { name: /^New chat/ }).first().click()
    // The empty chat was open already; the person comes back from the editor.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const rows = page.locator('[data-new-chat-row]')
    await step('four rows in their order', async () => {
      await expect(rows).toHaveCount(4)
      say('rows', await rows.allInnerTexts())
      expect(await rows.evaluateAll((all) => all.map((row) => (row as HTMLElement).dataset.newChatRow))).toEqual(['question', 'run-failed', 'failed', 'changes'])
      await rows.first().hover()
      await picture('1-rows')
    })
    await step('put away, and the box stays', async () => {
      const before = await top(page)
      await page.getByRole('button', { name: /^Put away: Run failed/ }).click()
      await expect(rows).toHaveCount(3)
      expect(Math.abs((await top(page)) - before)).toBeLessThan(2)
      say('kept', await stack.invoke('state::get', { scope: 'ade_new_chat', key: 'put_away' }))
      await page.reload()
      await expect(rows).toHaveCount(3, { timeout: 30_000 })
      await picture('2-put-away')
    })
    await step('changes only fill the box', async () => {
      await page.locator('[data-new-chat-row="changes"]').click()
      await expect(page.getByLabel('message composer')).toContainText('Review my current changes')
      await picture('3-filled')
    })
    await step('a small screen and light', async () => {
      await page.getByLabel('message composer').fill('')
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await page.waitForTimeout(400)
      await picture('4-light')
    })
    await step('a click opens the chat', async () => {
      await page.locator('[data-new-chat-row="question"]').click()
      await expect(page.locator(`[data-chat-session-id="${asks}"]`)).toBeVisible()
    })
    expect(failed).toEqual([])
  })
})
