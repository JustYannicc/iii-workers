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

/** What the made-up github worker says waits. */
let pulls: unknown[] = []
const asked: unknown[] = []

/** The stack with a folder worker, a model and one project "shop"; the page is on an empty new chat. */
async function start(page: Page, stack: HarnessStack, project = true) {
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
  git('remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  const log = openSync(path.join(PICS, 'ide.log'), 'a')
  spawn(path.join(BIN, 'ide'), ['--config', path.join(REPO, 'ide/config.yaml'), '--url', stack.ready.engine_url], { cwd: dir, stdio: ['ignore', log, log] })
  const { model } = stack.ready
  const router = registerWorker(stack.ready.engine_url)
  router.registerFunction('router::provider::list', async () => ({
    providers: [{ id: model.provider, available: true, configured: true, credential_env_var: null, default_model: model.id }],
  }))
  router.registerFunction(`provider::${model.provider}::refresh_models`, async () => ({}))
  router.registerFunction('github::pending', async ({ repos, before }: { repos?: unknown; before?: unknown }) => {
    asked.push(before ? { repos, before } : { repos })
    return { host: 'github.com', repos: [{ repo: 'acme/shop', items: pulls }], refresh_ms: 120_000 }
  })
  await expect
    .poll(async () => ((await stack.invoke('shell::exec', { command: 'git', args: ['--version'], cwd: shop }).catch(() => ({}))) as { exit_code?: number }).exit_code, { timeout: 60_000 })
    .toBe(0)
  if (project) {
    await stack.invoke('harness::projects::create', { name: 'Shop', color: 'teal', folders: [shop] })
    await stack.invoke('harness::folders::upsert', { path: shop })
  }
  await page.waitForTimeout(5_000)
  // This stack has no approval gate: the page is told of one that only knows a chat's mode.
  let mode = 'manual'
  const lists = new Set<string>()
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((raw) => {
      let m
      try { m = JSON.parse(String(raw)) } catch { return server.send(raw) }
      if (m.type === 'invokefunction') {
        if (m.function_id === 'engine::workers::list') lists.add(m.invocation_id)
        if (/^approval::(get-settings|set-mode)$/.test(m.function_id)) {
          if (m.data?.mode) mode = m.data.mode
          return ws.send(JSON.stringify({ type: 'invocationresult', invocation_id: m.invocation_id, function_id: m.function_id, result: { settings: { mode, approved_always: [], always_allow: [], mode_set_at: 1 } } }))
        }
      }
      server.send(raw)
    })
    server.onMessage((raw) => {
      let m
      try { m = JSON.parse(String(raw)) } catch { return ws.send(raw) }
      if (m.type === 'invocationresult' && lists.delete(m.invocation_id) && Array.isArray(m.result?.workers)) {
        m.result.workers.push({ ...m.result.workers[0], id: 'gate', name: 'approval-gate' })
        return ws.send(JSON.stringify(m))
      }
      ws.send(raw)
    })
  })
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
    await step('somebody who has chats gets no starter cards', async () => {
      await expect(page.getByText('See what iii can do')).toHaveCount(0)
      await picture('5-nothing-under-it')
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
      // As a person erases it, once the caret is where the words are.
      const box = page.getByLabel('message composer')
      await box.click()
      await page.keyboard.press('Control+A')
      await page.waitForTimeout(100)
      await page.keyboard.press('Delete')
      await expect(box).toHaveText('')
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

test.describe('pulls', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('pull requests stand between the chats and what was left off: pulls', async ({ page, stack }) => {
    const pull = (number: number, title: string, reason: string) => ({
      kind: 'pr',
      repo: 'acme/shop',
      number,
      title,
      updated_at: new Date(Date.now() - number * 60_000).toISOString(),
      pr: { head_sha: `c${number}`, checks: { failed: 1 } },
      waits: { reason, at: null },
    })
    pulls = [
      pull(12, 'Wait for the stock before the order', 'checks'),
      pull(31, 'Refunds in the currency of the order', 'checks'),
      pull(48, 'Say when a parcel is late', 'review'),
      pull(50, 'Merge me', 'ready'),
    ]
    const shop = await start(page, stack)
    const { failed, picture, step } = steps(page, 'pulls')
    await startReady(page, stack, say, () => picture('no-model'))
    const made = (await stack.invoke('session::create', { title: 'Which currency do refunds use?' })) as { meta: { session_id: string } }
    await stack.invoke('session::set-status', { session_id: made.meta.session_id, status: 'done', reason: 'awaiting answer' })
    writeFileSync(path.join(shop, 'app.txt'), 'two\n')
    const traces = page.getByRole('region', { name: 'panel 2 of 2' })
    if (await traces.count()) await traces.getByRole('button', { name: 'close panel' }).click()
    await page.getByRole('button', { name: /^New chat/ }).first().click()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const rows = page.locator('[data-new-chat-row]')
    const kinds = () => rows.evaluateAll((all) => all.map((row) => (row as HTMLElement).dataset.newChatRow))
    await step('one for each reason, between chats and changes', async () => {
      await expect(rows).toHaveCount(4)
      say('rows', await rows.allInnerTexts(), 'asked', asked)
      expect(await kinds()).toEqual(['question', 'pull-checks', 'pull-review', 'changes'])
      expect(asked).toEqual([{ repos: ['acme/shop'] }])
      await picture('1-light')
    })
    await step('dark', async () => {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.waitForTimeout(400)
      await picture('2-dark')
    })
    await step('put away, the next one of that reason comes', async () => {
      await page.getByRole('button', { name: /^Put away: Checks failed, #12/ }).click()
      await expect(page.locator('[data-new-chat-row="pull-checks"]')).toContainText('#31')
      await picture('3-next')
    })
    await step('a click opens its page', async () => {
      await page.context().route('https://github.com/**', (route) => route.fulfill({ body: 'made up' }))
      const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('[data-new-chat-row="pull-review"]').click()])
      await tab.waitForLoadState()
      expect(tab.url()).toBe('https://github.com/acme/shop/pull/48')
      await tab.close()
    })
    await step("a phone's width", async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(800)
      await picture('4-phone-width')
      const box = await rows.first().boundingBox()
      expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390)
    })
    expect(asked).toHaveLength(1)
    expect(failed).toEqual([])
  })
})

test.describe('help', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('what was asked again and again can be a schedule: help', async ({ page, stack }) => {
    pulls = []
    const shop = await start(page, stack)
    const { failed, picture, step } = steps(page, 'help')
    await startReady(page, stack, say, () => picture('no-model'))
    const made = (await stack.invoke('session::create', { title: 'Which currency do refunds use?' })) as { meta: { session_id: string } }
    await stack.invoke('session::set-status', { session_id: made.meta.session_id, status: 'done', reason: 'awaiting answer' })
    const words = 'Sum up the open invoices and say who is late'
    await page.evaluate(
      ([folder, words]) => {
        // As the page itself names them.
        const hash = (text: string) => {
          let h = 5381
          for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0
          return h.toString(36)
        }
        const today = Math.floor(Date.now() / 86_400_000)
        const where = hash(folder)
        localStorage.setItem(
          'iii-asked-again',
          JSON.stringify({ [hash(`${where} ${words.toLowerCase()}`)]: { folder: where, words, days: [today - 3, today - 2, today - 1], at: Date.now() - 86_400_000 } }),
        )
      },
      [shop, words],
    )
    await page.reload()
    const traces = page.getByRole('region', { name: 'panel 2 of 2' })
    if (await traces.count()) await traces.getByRole('button', { name: 'close panel' }).click()
    await page.getByRole('button', { name: /^New chat/ }).first().click()
    const offer = page.locator('[data-new-chat-row="schedule"]')
    await step('the offer stands last', async () => {
      await expect(offer).toBeVisible({ timeout: 30_000 })
      await expect(offer).toContainText(words)
      await expect(page.locator('[data-new-chat-row]').last()).toHaveAttribute('data-new-chat-row', 'schedule')
      await picture('1-offer')
    })
    await step("a phone's width still shows the words", async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(800)
      await picture('2-phone-width')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(500)
    })
    await step('it only fills the box', async () => {
      await offer.click()
      await expect(page.getByLabel('message composer')).toContainText('Set up a schedule')
      await expect(page.getByLabel('message composer')).toContainText(words)
      await picture('3-filled')
    })
    await step('typing counts as typed, in a real browser', async () => {
      await page.getByLabel('message composer').fill('')
      await page.getByLabel('message composer').click()
      await page.keyboard.type('Check that the backup ran tonight')
      await page.keyboard.press('Enter')
      await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('iii-asked-again') ?? '{}')).length)).toBe(2)
      expect(await page.evaluate(() => localStorage.getItem('iii-asked-again'))).not.toContain('backup')
    })
    expect(failed).toEqual([])
  })
})

test.describe('key', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  const headline = (page: Page) => page.locator('.chat-welcome-heading h1')
  const link = (page: Page) => page.getByRole('button', { name: 'or start without a project' })

  test('a chat with a project: the link shows its key', async ({ page, stack }) => {
    await start(page, stack)
    const { failed, picture, step } = steps(page, 'key')
    await startReady(page, stack, say, () => picture('no-model'))
    await step('the tooltip names the key', async () => {
      await expect(headline(page)).toContainText('What should we build in')
      say('title', await link(page).getAttribute('title'))
      await expect(link(page)).toHaveAttribute('title', /^Start without a project \(.+\)$/)
      await picture('1-project')
    })
    await step('the link starts without one', async () => {
      await link(page).click()
      await expect(headline(page)).toHaveText(/What should we work on\?/)
      await expect(link(page)).toHaveCount(0)
      await picture('2-without')
    })
    await step('a chat put in Shop by name', async () => {
      // With one project New chat asks nothing.
      const api = realpathSync(mkdtempSync('/tmp/api-'))
      await stack.invoke('harness::projects::create', { name: 'Api', color: 'blue', folders: [api] })
      await stack.invoke('harness::folders::upsert', { path: api })
      await page.waitForTimeout(2_000)
      await page.getByRole('button', { name: /^New chat/ }).first().click()
      await page.waitForTimeout(1_000)
      await picture('3-asked')
      const list = page.getByRole('dialog').filter({ has: page.getByRole('option', { name: /Shop/ }) }).first()
      await list.screenshot({ path: `${PICS}/new-chat-in.png` })
      const hints = await list.getByText(/^(Navigate|Select|Search|Keep .*)$/).evaluateAll((all) => all.map((e) => ({ text: e.textContent, cut: e.scrollWidth - e.clientWidth })))
      say('hints', hints)
      expect(hints.length).toBe(4)
      expect(hints.filter(({ cut }) => cut > 0)).toEqual([])
      await page.getByRole('option', { name: /Shop/ }).first().click()
      await expect(headline(page)).toContainText('What should we build in')
      await picture('4-in-shop')
    })
    await step('a new chat in this project, by its key', async () => {
      const box = page.getByLabel('message composer').first()
      await box.click()
      await page.keyboard.insertText('half a thought')
      await expect(box).toContainText('half a thought')
      await page.keyboard.press('Alt+Shift+G')
      await expect(box).toHaveText('')
      await expect(headline(page)).toContainText('What should we build in')
      await expect(headline(page)).toContainText('shop')
      await expect(page.getByRole('option')).toHaveCount(0)
      await picture('4b-here')
    })
    await step('the palette shows both keys', async () => {
      await page.keyboard.press('Control+K')
      const palette = page.getByRole('dialog').first()
      await expect(palette).toBeVisible()
      await page.keyboard.insertText('new chat')
      await expect(palette.getByText('New chat in Shop')).toBeVisible()
      await page.waitForTimeout(500)
      await palette.screenshot({ path: `${PICS}/keys.png` })
      await page.keyboard.press('Escape')
      await page.waitForTimeout(500)
      if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    })
    await step('the key does what the link does', async () => {
      await page.keyboard.press('Alt+Shift+N')
      await expect(headline(page)).toHaveText(/What should we work on\?/)
      await picture('5-by-key')
    })
    expect(failed).toEqual([])
  })

  test('no project yet: their screen over my composer', async ({ page, stack }) => {
    await start(page, stack, false)
    const { failed, picture, step } = steps(page, 'none')
    await startReady(page, stack, say, () => picture('no-model'))
    await step('it stands in the middle', async () => {
      say('headline', await headline(page).innerText())
      await picture('1-empty')
      const add = page.getByRole('button', { name: 'Add project', exact: true })
      await expect(add).toBeVisible()
      const box = await page.locator('.composer-card').first().boundingBox()
      const h = await headline(page).boundingBox()
      if (!box || !h) throw new Error('not drawn')
      say('middles', h.x + h.width / 2, box.x + box.width / 2)
      expect(Math.abs(h.x + h.width / 2 - box.x - box.width / 2)).toBeLessThan(3)
    })
    await step('the row has the folder, and opens it', async () => {
      const folder = page.locator('.composer-context-row [data-new-chat-folder] button').first()
      say('row', await page.locator('.composer-context-row').innerText().catch(() => 'none'))
      await expect(folder).toBeVisible()
      await folder.click()
      await expect(page.getByRole('dialog', { name: 'Choose a folder' })).toBeVisible()
      await picture('1b-folder')
      await page.keyboard.press('Escape')
    })
    await step('narrow and light', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(500)
      await picture('2-narrow')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await page.waitForTimeout(300)
      await picture('3-light')
    })
    await step('without a project', async () => {
      await page.getByRole('button', { name: 'Start without a project' }).click()
      await expect(headline(page)).toHaveText(/What should we work on\?/)
      await expect(page.getByRole('button', { name: 'Add project', exact: true })).toHaveCount(0)
      await picture('4-without')
    })
    expect(failed).toEqual([])
  })
})

test.describe('like T3', () => {
  test.use({ colorScheme: 'dark' })
  const heading = (page: Page) => page.locator('.chat-welcome-heading h1')
  const row = (page: Page) => page.locator('.composer-context-row')
  const says = async (page: Page) => {
    const card = await page.locator('.composer-card').first().boundingBox()
    const head = await heading(page).boundingBox()
    say('box', await page.locator('.composer-shell').first().getAttribute('data-composer'), 'row', await row(page).innerText().catch(() => 'none'), 'card', card, 'heading', head)
  }
  const alone = async (page: Page) => {
    const traces = page.getByRole('region', { name: 'panel 2 of 2' })
    if (await traces.count()) await traces.getByRole('button', { name: 'close panel' }).click()
    await page.getByRole('button', { name: /^New chat/ }).first().click().catch(() => undefined)
    await page.waitForTimeout(1_500)
  }

  test.describe('big', () => {
    test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
    test('like T3, desktop', async ({ page, stack }) => {
      await start(page, stack)
      const { failed, picture, step } = steps(page, 'desk')
      await startReady(page, stack, say, () => picture('no-model'))
      await alone(page)
      await step('new', async () => {
        await says(page)
        await picture('1-new')
        await expect(heading(page)).toContainText('What should we build in')
        await expect(row(page)).toBeVisible()
        await expect(page.locator('.composer-tray')).toHaveCount(0)
        await expect(row(page).locator('[data-new-chat-permissions]')).toBeVisible()
      })
      await step('the name says it is a choice', async () => {
        await heading(page).getByRole('button').first().hover()
        await page.waitForTimeout(900)
        await picture('2-hovered')
      })
      await step('and opens the projects', async () => {
        await heading(page).getByRole('button').first().click()
        await expect(page.getByRole('dialog', { name: 'Choose a folder' })).toBeVisible()
        await picture('3-picker')
        await page.getByRole('dialog', { name: 'Choose a folder' }).getByText('No project').first().click()
        await expect(heading(page)).toHaveText(/What should we work on/)
        await picture('4-no-project')
        await heading(page).getByRole('button').first().click()
        await page.getByRole('dialog').getByText('shop', { exact: true }).first().click()
        await expect(heading(page)).toContainText('shop')
      })
      await step('the branch', async () => {
        await row(page).locator('[data-project-controls] button').first().click()
        await page.waitForTimeout(700)
        await picture('5-branch')
        await page.keyboard.press('Escape')
      })
      await step('light', async () => {
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
        await page.waitForTimeout(300)
        await picture('6-light')
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      })
      await step('the first message takes the row away', async () => {
        await openSession(page, stack)
        const done = stack.waitForTurnCompleted()
        await stack.send()
        await done
        await expect(row(page)).toHaveCount(0)
        await picture('7-started')
      })
      expect(failed).toEqual([])
    })
    test('like T3, the new box', async ({ page, stack }) => {
      await page.addInitScript(() => localStorage.setItem('iii-composer', 'rich'))
      await start(page, stack)
      const { failed, picture, step } = steps(page, 'rich')
      await startReady(page, stack, say, () => picture('no-model'))
      await alone(page)
      await step('new', async () => {
        await says(page)
        await picture('1-new')
        await expect(heading(page)).toContainText('What should we build in')
        await expect(row(page)).toBeVisible()
        await expect(page.locator('.composer-tray')).toHaveCount(0)
        await expect(row(page).locator('[data-new-chat-permissions]')).toBeVisible()
      })
      await step('the name says it is a choice', async () => {
        await heading(page).getByRole('button').first().hover()
        await page.waitForTimeout(900)
        await picture('2-hovered')
      })
      await step('and opens the projects', async () => {
        await heading(page).getByRole('button').first().click()
        await expect(page.getByRole('dialog', { name: 'Choose a folder' })).toBeVisible()
        await picture('3-picker')
        await page.getByRole('dialog', { name: 'Choose a folder' }).getByText('No project').first().click()
        await expect(heading(page)).toHaveText(/What should we work on/)
        await picture('4-no-project')
        await heading(page).getByRole('button').first().click()
        await page.getByRole('dialog').getByText('shop', { exact: true }).first().click()
        await expect(heading(page)).toContainText('shop')
      })
      await step('the branch', async () => {
        await row(page).locator('[data-project-controls] button').first().click()
        await page.waitForTimeout(700)
        await picture('5-branch')
        await page.keyboard.press('Escape')
      })
      await step('light', async () => {
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
        await page.waitForTimeout(300)
        await picture('6-light')
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      })
      await step('the first message takes the row away', async () => {
        await openSession(page, stack)
        const done = stack.waitForTurnCompleted()
        await stack.send()
        await done
        await expect(row(page)).toHaveCount(0)
        await picture('7-started')
      })
      expect(failed).toEqual([])
    })
  })

  test.describe('small', () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    test('like T3, a phone', async ({ page, stack }) => {
      await start(page, stack)
      const { failed, picture, step } = steps(page, 'phone')
      await page.waitForTimeout(5_000)
      await step('new', async () => {
        await says(page)
        await picture('1-new')
        await expect(row(page)).toBeVisible()
        await expect(page.locator('.composer-tray')).toHaveCount(0)
        const permissions = row(page).locator('[data-new-chat-permissions] button').first()
        await expect(permissions).toBeVisible()
        expect((await permissions.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(1)
      })
      await step('the permissions', async () => {
        await row(page).locator('[data-new-chat-permissions] button').first().tap()
        await page.waitForTimeout(700)
        await picture('2-permissions')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(500)
      })
      await step('the project', async () => {
        await heading(page).getByRole('button').first().tap()
        await page.waitForTimeout(700)
        await picture('3-projects')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(500)
      })
      await step('written', async () => {
        await page.getByLabel('message composer').first().tap()
        await page.keyboard.type('Tidy up the shop')
        await page.waitForTimeout(400)
        await picture('4-written')
        await expect(row(page)).toBeVisible()
      })
      expect(failed).toEqual([])
    })
  })

  test('like T3, other sizes', async ({ page, stack }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    // Another machine is known, so the row names this one.
    await page.addInitScript(() => localStorage.setItem('iii-engines', JSON.stringify([{ id: 'studio', name: 'studio', url: 'ws://studio.example:49134' }])))
    await start(page, stack)
    const { failed, picture, step } = steps(page, 'sizes')
    await startReady(page, stack, say, () => picture('no-model'))
    await alone(page)
    for (const [name, width, height] of [['machine', 1440, 900], ['narrow', 760, 800], ['low', 1280, 520], ['phone', 390, 844]] as const)
      await step(name, async () => {
        await page.setViewportSize({ width, height })
        await page.waitForTimeout(900)
        await says(page)
        await picture(name)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(1)
      })
    expect(failed).toEqual([])
  })
})

test.describe('first message', () => {
  test.use({ colorScheme: 'dark' })
  /** Typed and sent from the page, as a person does it. */
  async function send(page: Page, stack: HarnessStack, prefix: string, tap: boolean) {
    const shop = await start(page, stack)
    const { failed, picture, step } = steps(page, prefix)
    await page.waitForTimeout(5_000)
    const row = page.locator('.composer-context-row')
    const box = page.getByLabel('message composer').first()
    await step('typed', async () => {
      await expect(page.locator('.chat-welcome-heading h1')).toContainText(tap ? 'What should we build?' : 'What should we build in')
      await expect(row).toBeVisible()
      await (tap ? box.tap() : box.click())
      await page.keyboard.type('Tidy up the shop')
      await picture('1-typed')
    })
    await step('sent', async () => {
      const button = page.getByRole('button', { name: 'send message' })
      const seen = page.evaluate(async () => {
        // What stands around the box from the send on, frame by frame.
        const states: string[] = []
        const end = performance.now() + 4_000
        while (performance.now() < end) {
          const has = (q: string) => [...document.querySelectorAll<HTMLElement>(q)].some((e) => e.checkVisibility())
          const now = `row ${has('.composer-context-row')} strip ${has('.composer-tray')} welcome ${has('.chat-welcome-heading h1')} permissions ${has('[data-fold^="permission"], [data-permission-button]')}`
          if (states.at(-1) !== now) states.push(now)
          await new Promise(requestAnimationFrame)
        }
        return states
      })
      await (tap ? button.tap() : button.click())
      say('from the send on', await seen)
      await expect(page.getByText('Tidy up the shop').first()).toBeVisible()
      await expect(row).toHaveCount(0)
      await expect(page.locator('.composer-tray:visible')).toHaveCount(0)
      await expect(box).toHaveText('')
      await picture('2-sent')
    })
    await step('the chat works in the shop', async () => {
      const list = JSON.stringify(await stack.invoke('session::list', {}))
      say('sessions', list.slice(0, 1500))
      expect(list).toContain(shop)
      await page.waitForTimeout(3_000)
      await picture('3-later')
    })
    expect(failed).toEqual([])
  }
  test.describe('desktop', () => {
    test.use({ viewport: { width: 1440, height: 900 } })
    test('first message, desktop', async ({ page, stack }) => {
      await send(page, stack, 'first-desktop', false)
    })
  })
  test.describe('small', () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    test('first message, a phone', async ({ page, stack }) => {
      await send(page, stack, 'first-phone', true)
    })
  })
})

test('worktrees, all scenes', async ({ page, stack }) => {
  test.setTimeout(1_200_000)
  const repo = await start(page, stack)
  await page.close()
  const child = spawn('node', ['zz-worktree.mjs'], { cwd: process.cwd(), env: { ...process.env, PAGE_URL: `${stack.consoleUrl.replace(/\/$/, '')}/`, SHOTS: PICS, REPO: repo }, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const out of [child.stdout, child.stderr]) out.on('data', (text) => say(String(text).trimEnd()))
  expect(await new Promise((resolve) => child.on('exit', resolve))).toBe(0)
})

// Words the page puts into a new chat, erased again: do they come back?
for (const way of ['fill', 'keys'] as const) {
  test.describe(`again by ${way}`, () => {
    test.use({ viewport: { width: 1440, height: 900 } })
    test(`the page's words are erased, again by ${way}`, async ({ page, stack }) => {
      const shop = await start(page, stack)
      await startReady(page, stack, say, () => page.screenshot({ path: `${PICS}/again-no-model.png` }))
      await stack.invoke('session::create', { title: 'Another chat' })
      writeFileSync(path.join(shop, 'app.txt'), 'two\n')
      await page.getByRole('button', { name: /^New chat/ }).first().click()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      const row = page.locator('[data-new-chat-row="changes"]')
      const box = page.getByLabel('message composer').first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await page.reload()
      await expect(row).toBeVisible({ timeout: 30_000 })
      const bad: unknown[] = []
      for (let round = 0; round < 30; round++) {
        await row.click()
        await expect(box).toContainText('Review my current changes')
        if (round % 2) await page.screenshot()
        await page.waitForTimeout([0, 100, 700][round % 3])
        await box.evaluate((element) => {
          const w = window as unknown as { seen: string[] }
          const read = () => (element.textContent ?? '').slice(0, 12)
          const seen = [read()]
          w.seen = seen
          new MutationObserver(() => {
            if (seen.at(-1) !== read()) seen.push(read())
          }).observe(element, { childList: true, subtree: true, characterData: true })
        })
        if (way === 'fill') await box.fill('')
        else {
          await box.click()
          await page.keyboard.press('Control+A')
          await page.waitForTimeout(100)
          await page.keyboard.press('Delete')
        }
        await page.waitForTimeout(1_200)
        if (await box.textContent()) {
          const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
          bad.push({ round, kind: seen.includes('') ? 'CAME BACK' : 'WAS NEVER ERASED', seen })
          for (let more = 0; more < 5 && (await box.textContent()); more++) {
            await box.click()
            await page.keyboard.press('Control+A')
            await page.waitForTimeout(300)
            await page.keyboard.press('Delete')
            await page.waitForTimeout(300)
          }
        }
        await expect(row).toBeVisible()
      }
      say('again by', way, `${bad.length} of 30`, bad)
      expect(bad).toEqual([])
    })
  })
}
