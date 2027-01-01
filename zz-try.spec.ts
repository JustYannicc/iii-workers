import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1600, height: 900 } })
test.setTimeout(420_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
type Stack = Parameters<typeof openSession>[1]

function worker(stack: Stack, name: string, cwd: string, args: string[] = []) {
  const log = openSync(path.join(PICS, `${name}.log`), 'a')
  return spawn(
    path.join(BIN, name),
    [...args, '--url', stack.ready.engine_url],
    { cwd, stdio: ['ignore', log, log] },
  )
}

async function start(page: Page, stack: Stack) {
  mkdirSync(PICS, { recursive: true })
  page.setDefaultTimeout(15_000)
  const root = path.join(mkdtempSync('/tmp/n14-'), 'repo')
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, 'README.md'), '# panels demo\n')
  const site = createServer((request, response) => {
    const name = decodeURIComponent((request.url ?? '/').slice(1))
    response.setHeader('content-type', 'text/html')
    response.end(`<title>${name}</title><h1>${name}</h1>`)
  })
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done))
  const { port } = site.address() as AddressInfo
  const ide = worker(stack, 'ide', path.dirname(root), [
    '--config',
    path.join(REPO, 'ide/config.yaml'),
  ])
  await stack.invoke('session::patch-meta', {
    session_id: stack.ready.session.id,
    set: { fs_scope: { root } },
  })
  page.on(
    'console',
    (m) =>
      m.type() === 'error' &&
      console.log('TRY page error', m.text().slice(0, 300)),
  )
  page.on('pageerror', (e) => console.log('TRY PAGE THREW', e.message))
  return { ide, site, home: path.dirname(root), at: (name: string) => `http://127.0.0.1:${port}/${name}` }
}

function steps(page: Page, name: string) {
  const failed: string[] = []
  const shot = async (title: string) => {
    await page.mouse.move(2, 2)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${PICS}/${name}-${title}.png` })
  }
  const step = async (title: string, run: () => Promise<void>) => {
    try {
      await run()
      console.log('TRY OK', name, title)
    } catch (error) {
      failed.push(title)
      console.log('TRY FAILED', name, title, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/${name}-failed-${title}.png` }).catch(() => undefined)
    }
  }
  return { failed, shot, step }
}

const browserPage = (page: Page) => page.locator('.br-ui-browser:visible')
const panes = (page: Page) => page.locator('[data-workspace-pane-id]')
/** The tabs of every browser on screen, those of a sub-agent marked. */
const strips = (page: Page) =>
  browserPage(page).evaluateAll((all) =>
    all.map((one) => [...one.querySelectorAll('.br-ui-tab')].map((tab) => `${tab.textContent?.trim()}${tab.querySelector('.br-ui-tab-part') ? ' (part)' : ''}`)),
  )
/** Each pane's share of the window, in per cent. */
const widths = (page: Page) =>
  panes(page).evaluateAll((all) =>
    all.map((pane) =>
      Math.round((pane.getBoundingClientRect().width / window.innerWidth) * 100),
    ),
  )

/** The chat in the first column, from the list. It folds away when space is short. */
async function pick(page: Page, title: string, id: string) {
  // A page that has just opened may fold the list away.
  await page.waitForTimeout(1_200)
  const row = page.getByRole('button', { name: `open ${title}`, exact: true }).first()
  if (!(await row.isVisible())) await page.getByRole('button', { name: 'show chats' }).first().click()
  await row.getByText(title, { exact: true }).click({ position: { x: 4, y: 4 } })
  await expect(page.locator(`[data-chat-session-id="${id}"]`).first()).toBeVisible()
  await page.waitForTimeout(1_200)
}

test('panels: beside the sub-agent, and in another chat', async ({ page, stack }) => {
  const { ide, site, home, at } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'panels')
  const browser: ChildProcess = worker(stack, 'browser', home)
  const root = stack.ready.session.id
  const make = async (title: string, metadata: Record<string, unknown> = {}) =>
    ((await stack.invoke('session::create', { title, metadata })) as { session_id: string }).session_id
  const startTab = (name: string, chat: string) =>
    stack.invoke('browser::sessions::start', { url: at(name), conversation_id: chat, preview: false })
  const open = (screen: string, chat: string) =>
    stack.invoke('ade::workspace::open', { screen, conversation_id: chat })
  const ready = (call: () => Promise<unknown>) =>
    expect(async () => void (await call())).toPass({ timeout: 90_000, intervals: [1_000] })
  await openSession(page, stack)
  await ready(() => stack.invoke('browser::sessions::list', {}))
  await ready(() => stack.invoke('shell::pty::sessions', {}))
  const sub = await make('Researcher', { parent_session_id: root })
  const other = await make('Elsewhere')
  await startTab('Sub notes', sub)
  await startTab('Own page', root)
  await open('ext:browser', sub)
  await open('ext:browser', root)
  await open('ext:ide', sub)
  await expect(browserPage(page)).toHaveCount(1, { timeout: 30_000 })

  const ofChat = ['Sub notes (part)', 'Own page']
  const ofSub = ['Sub notes']
  const seen = async (expected: string[][]) => {
    await expect.poll(() => strips(page), { timeout: 20_000 }).toEqual(expected)
    console.log('TRY strips', JSON.stringify(await strips(page)))
  }
  await step('1 the three panels leave the chat its room', async () => {
    await expect(page.getByText('What are we working on?').first()).toBeVisible({ timeout: 30_000 })
    const all = await widths(page)
    console.log('TRY widths', JSON.stringify(all))
    expect(all[0]).toBeGreaterThan(14)
    await shot('1-three-panels')
  })
  await step('2 beside the sub-agent both of its pages, and only its own tab', async () => {
    await page.getByText('Researcher', { exact: true }).first().click()
    await expect(page.locator(`[data-chat-session-id="${sub}"]`).first()).toBeVisible()
    await page.waitForTimeout(1_200)
    await shot('2-beside-the-sub-agent')
    const own = (await stack.invoke('ade::workspace::list', { conversation_id: sub })) as {
      chat_panels: { screen: string; tabs?: string[] }[]
    }
    expect(own.chat_panels.flatMap((panel) => [panel.screen, ...(panel.tabs ?? [])]).sort()).toEqual(['ext:browser', 'ext:ide'])
    // The chat is still on screen, and its own browser with it. The sub-agent's stands behind its IDE.
    await expect(browserPage(page)).toHaveCount(1)
    await page.locator('[data-workspace-pane-id]').filter({ hasText: 'What are we working on?' }).getByText('browser', { exact: true }).first().click()
    await expect(browserPage(page)).toHaveCount(2)
    await seen([ofChat, ofSub])
    await shot('2-its-browser')
  })
  await step('3 another chat has none of it, the sub-agent keeps its own', async () => {
    await pick(page, 'Elsewhere', other)
    await seen([ofSub])
    await shot('3-elsewhere')
  })
  await step('4 back in the first chat everything is there again', async () => {
    await pick(page, stack.ready.session.title, root)
    await seen([ofChat, ofSub])
    await shot('4-back')
  })
  await step('5 after a reload, too', async () => {
    await page.reload()
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2_000)
    if (!(await page.locator(`[data-chat-session-id="${root}"]`).first().isVisible())) await pick(page, stack.ready.session.title, root)
    await seen([ofChat, ofSub])
    await shot('5-after-a-reload')
  })
  for (const process of [browser, ide]) process.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps panels', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('preview: the preview names another chat', async ({ page, stack }) => {
  const { ide, site, home, at } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'preview')
  const browser: ChildProcess = worker(stack, 'browser', home)
  const root = stack.ready.session.id
  const make = async (title: string, metadata: Record<string, unknown> = {}) =>
    ((await stack.invoke('session::create', { title, metadata })) as { session_id: string }).session_id
  const preview = (name: string, chat: string) =>
    stack.invoke('browser::sessions::start', { url: at(name), conversation_id: chat })
  await openSession(page, stack)
  await expect(async () => void (await stack.invoke('browser::sessions::list', {}))).toPass({ timeout: 90_000, intervals: [1_000] })
  await page.waitForTimeout(3_000)
  const sub = await make('Researcher', { parent_session_id: root })
  const other = await make('Elsewhere')
  const card = page.getByRole('region', { name: 'Live browser preview' })
  const label = card.getByText('Another chat', { exact: true })
  await step('1 a sub-agent of the chat on screen is not another chat', async () => {
    await preview('Sub notes', sub)
    await expect(card.locator('img').first()).toBeVisible({ timeout: 40_000 })
    await page.waitForTimeout(2_000)
    await shot('1-sub-agent')
    await expect(label).toHaveCount(0)
  })
  await step('2 another chat is named, behind the one on screen', async () => {
    await preview('Elsewhere page', other)
    await expect(card.locator('.br-ui-pip-card')).toHaveCount(2, { timeout: 40_000 })
    await page.waitForTimeout(1_500)
    await shot('2-folded')
    // The card behind gets its picture, and its name with it, when the deck is fanned out.
    await card.getByRole('button', { name: 'Fan the preview out' }).click()
    await expect(label).toBeVisible({ timeout: 20_000 })
    await expect(card.locator('.br-ui-pip-card').last().locator('.br-ui-pip-chat')).toHaveCount(0)
    await shot('2-another-chat')
    await card.getByRole('button', { name: 'Fold the preview' }).click()
  })
  await step('3 with that chat on screen it is the other way round', async () => {
    await pick(page, 'Elsewhere', other)
    await expect(label).toHaveCount(1)
    await expect(card.locator('.br-ui-pip-card').last().locator('.br-ui-pip-chat')).toHaveCount(0)
    await shot('3-the-other-way')
  })
  for (const process of [browser, ide]) process.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps preview', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('full: a panel fills the workspace and goes back', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'full')
  await openSession(page, stack)
  await expect(async () => void (await stack.invoke('ade::workspace::open', { screen: 'workers' }))).toPass({ timeout: 60_000, intervals: [1_000] })
  await expect(panes(page)).toHaveCount(3, { timeout: 20_000 })
  await page.waitForTimeout(1_500)
  const shown = () => page.locator('[data-workspace-pane-id]:visible')
  const traces = page.locator('[data-workspace-pane-id]').filter({ has: page.getByLabel('search traces') })
  const field = traces.getByLabel('search traces')
  let before: number[] = []
  await step('1 three panels, then one', async () => {
    before = await widths(page)
    console.log('TRY widths', JSON.stringify(before))
    await field.fill('login')
    await shot('1-three')
    await field.click()
    await page.keyboard.press('Alt+Shift+E')
    await expect(shown()).toHaveCount(1)
    await expect(field).toBeVisible()
    await expect(field).toBeFocused()
    await shot('2-one')
  })
  await step('2 the same key brings them back as they were', async () => {
    await page.keyboard.press('Alt+Shift+E')
    await expect(shown()).toHaveCount(3)
    await expect(field).toHaveValue('login')
    expect(await widths(page)).toEqual(before)
    await shot('3-back')
  })
  await step('3 the row above it does, too', async () => {
    await field.click()
    await page.keyboard.press('Alt+Shift+E')
    await expect(shown()).toHaveCount(1)
    await page.getByRole('button', { name: /^Show all panels/ }).click()
    await expect(shown()).toHaveCount(3)
  })
  await step('4 going to another panel brings them back, with the focus there', async () => {
    await field.click()
    await page.keyboard.press('Alt+Shift+E')
    await expect(shown()).toHaveCount(1)
    // This one stands down while a field has the caret.
    await field.evaluate((element) => (element as HTMLElement).blur())
    await page.keyboard.press('Alt+Shift+C')
    await expect(shown()).toHaveCount(3)
    const inChat = () =>
      page.evaluate(() => !!document.activeElement?.closest('[data-workspace-pane-id]')?.querySelector('[data-chat-session-id]'))
    await expect.poll(inChat).toBe(true)
    await shot('4-chat')
  })
  await step('5 the divider can be grabbed beside its line', async () => {
    const line = await page.getByRole('separator', { name: 'resize panels' }).first().boundingBox()
    if (!line) throw new Error('no divider')
    const y = line.y + 300
    await page.mouse.move(line.x - 2, y)
    await page.mouse.down()
    await page.mouse.move(line.x + 78, y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(600)
    const after = await widths(page)
    console.log('TRY widths after', JSON.stringify(after))
    expect(after[0]).toBeGreaterThan(before[0])
  })
  await step('6 a page an agent opens behind it is seen', async () => {
    await field.click()
    await page.keyboard.press('Alt+Shift+E')
    await expect(shown()).toHaveCount(1)
    await stack.invoke('ade::workspace::open', { screen: 'ext:ide' })
    await expect(shown()).toHaveCount(4, { timeout: 20_000 })
    await shot('5-opened-behind')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps full', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('database: it comes back as it was left', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'database')
  const root = stack.ready.session.id
  const { session_id: other } = (await stack.invoke('session::create', { title: 'Elsewhere' })) as { session_id: string }
  const sql = (text: string) => stack.invoke('database::execute', { sql: text })
  await expect(async () => void (await sql('create table if not exists orders (id integer primary key, status text, total integer)'))).toPass({ timeout: 60_000, intervals: [1_000] })
  await sql("insert into orders (status, total) values ('open', 40), ('paid', 250), ('paid', 120), ('void', 900)")
  await sql('create table customers (id integer primary key, name text)')
  await sql("insert into customers (name) values ('Ada')")
  await openSession(page, stack)
  const open = (chat: string) =>
    stack.invoke('ade::workspace::open', { screen: 'ext:database', belongs_to: 'chat', conversation_id: chat })
  const db = page.locator('.db-ui-shell:visible')
  const chip = db.getByRole('textbox', { name: /SQL condition/ })
  const total = db.getByRole('columnheader', { name: /total/ })
  const asLeft = async () => {
    await expect(db).toHaveCount(1, { timeout: 20_000 })
    await expect(chip).toHaveValue("status <> 'void'", { timeout: 20_000 })
    await expect(total).toHaveAttribute('aria-sort', 'descending')
    await expect(db.locator('tbody tr').first()).toContainText('250')
    await expect(db.getByText('900', { exact: true })).toHaveCount(0)
  }
  await step('1 a table with a filter and a sort', async () => {
    await open(root)
    await expect(db).toBeVisible({ timeout: 30_000 })
    await db.locator('button[title="orders"]').first().click()
    await db.getByRole('button', { name: 'SQL', exact: true }).click()
    await chip.fill("status <> 'void'")
    await chip.press('Enter')
    await total.getByRole('button').first().click()
    if ((await total.getAttribute('aria-sort')) !== 'descending') await total.getByRole('button').first().click()
    await asLeft()
    await shot('1-left-like-this')
  })
  await step('2 another chat has its own', async () => {
    await pick(page, 'Elsewhere', other)
    await expect(db).toHaveCount(0)
    await open(other)
    await expect(db).toBeVisible({ timeout: 30_000 })
    await db.locator('button[title="customers"]').first().click()
    await expect(chip).toHaveCount(0)
    await shot('2-another-chat')
  })
  await step('3 back in the first one', async () => {
    await pick(page, stack.ready.session.title, root)
    await asLeft()
    await shot('3-back')
  })
  await step('4 after a look at another panel, and after a reload', async () => {
    await db.getByRole('tab', { name: 'Health' }).click()
    await db.getByRole('tab', { name: 'Data' }).click()
    await asLeft()
    await page.reload()
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2_000)
    if (!(await page.locator(`[data-chat-session-id="${root}"]`).first().isVisible())) await pick(page, stack.ready.session.title, root)
    await asLeft()
    await shot('4-after-a-reload')
  })
  await step('4b another table opened first after that has no filter', async () => {
    const table = async (name: string) => {
      const back = db.getByRole('button', { name: 'back to the table list' })
      if (await back.isVisible()) await back.click()
      await db.locator(`button[title="${name}"]`).filter({ visible: true }).first().click()
    }
    await table('customers')
    await expect(db.getByRole('columnheader', { name: /name/ }).first()).toBeVisible({ timeout: 20_000 })
    await expect(chip).toHaveCount(0)
    await shot('4b-another-table')
    await table('orders')
    await expect(total).toBeVisible({ timeout: 20_000 })
  })
  await step('5 the table is gone, so the list and no error', async () => {
    await page.goto('about:blank')
    await sql('drop table orders')
    await page.goto(stack.consoleUrl)
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2_000)
    if (!(await page.locator(`[data-chat-session-id="${root}"]`).first().isVisible())) await pick(page, stack.ready.session.title, root)
    await expect(db).toBeVisible({ timeout: 30_000 })
    await expect(db.getByText('customers', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 })
    await expect(chip).toHaveCount(0)
    await expect(db.getByText(/no such table/i)).toHaveCount(0)
    await shot('5-table-gone')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps database', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('state: it comes back to its scope and key', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'state')
  const root = stack.ready.session.id
  const { session_id: other } = (await stack.invoke('session::create', { title: 'Elsewhere' })) as { session_id: string }
  const set = (scope: string, key: string, value: unknown) => stack.invoke('state::set', { scope, key, value })
  await expect(async () => void (await set('n14-orders', 'o-1', { total: 250 }))).toPass({ timeout: 60_000, intervals: [1_000] })
  await set('n14-orders', 'o-2', { total: 40 })
  await set('n14-people', 'p-1', { name: 'Ada' })
  await openSession(page, stack)
  const open = (chat: string) =>
    stack.invoke('ade::workspace::open', { screen: 'ext:state-manager', belongs_to: 'chat', conversation_id: chat })
  const state = page.locator('.state-ui-shell:visible')
  const shows = (text: string) => state.getByText(text, { exact: true }).filter({ visible: true }).first()
  const asLeft = async () => {
    await expect(state).toHaveCount(1, { timeout: 20_000 })
    await expect(shows('o-1')).toBeVisible({ timeout: 20_000 })
    await expect(state.getByText(/250/).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 })
  }
  await step('1 a key of a scope is open', async () => {
    await open(root)
    await expect(state).toBeVisible({ timeout: 30_000 })
    await shows('n14-orders').click()
    await shows('o-1').click()
    await asLeft()
    await shot('1-left-like-this')
  })
  await step('2 another chat has its own', async () => {
    await pick(page, 'Elsewhere', other)
    await open(other)
    await expect(state).toBeVisible({ timeout: 30_000 })
    await shows('n14-people').click()
    await expect(shows('p-1')).toBeVisible()
    await shot('2-another-chat')
  })
  await step('3 back in the first one, and after a reload', async () => {
    await pick(page, stack.ready.session.title, root)
    await asLeft()
    await page.reload()
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2_000)
    if (!(await page.locator(`[data-chat-session-id="${root}"]`).first().isVisible())) await pick(page, stack.ready.session.title, root)
    await asLeft()
    await shot('3-after-a-reload')
  })
  await step('4 the key is gone, so its scope is open', async () => {
    await page.goto('about:blank')
    await stack.invoke('state::delete', { scope: 'n14-orders', key: 'o-1' })
    await page.goto(stack.consoleUrl)
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2_000)
    if (!(await page.locator(`[data-chat-session-id="${root}"]`).first().isVisible())) await pick(page, stack.ready.session.title, root)
    await expect(shows('o-2')).toBeVisible({ timeout: 20_000 })
    await expect(state.getByText('o-1', { exact: true })).toHaveCount(0)
    await shot('4-key-gone')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps state', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('owner: a page says whose it is, and an agent opens it there', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'owner')
  const root = stack.ready.session.id
  const { session_id: other } = (await stack.invoke('session::create', { title: 'Elsewhere' })) as { session_id: string }
  const get = async () => ((await stack.invoke('ade::workspace::get', {})) as { value: Record<string, unknown> }).value
  const open = (screen: string, chat: string) =>
    stack.invoke('ade::workspace::open', { screen, conversation_id: chat }) as Promise<{ placement: string }>
  await openSession(page, stack)
  const notes = page.getByText('The notes of this chat', { exact: true })
  const board = page.getByText('The board of all', { exact: true })
  const sdk = registerWorker(stack.ready.engine_url)
  sdk.registerFunction('notes::ui-content', async () => ({
    content_type: 'text/javascript',
    content: `import { createElement } from 'react'
export default function setup(host) {
  host.pages.register({ id: 'notes', title: 'Notes', belongsTo: 'chat', render: () => createElement('p', null, 'The notes of this chat') })
  host.pages.register({ id: 'board', title: 'Board', render: () => createElement('p', null, 'The board of all') })
}`,
  }))
  await step('1 the worker reads what the page says', async () => {
    expect((await get()).pageOwners ?? {}).not.toHaveProperty('ext:notes')
    sdk.observe({ function_id: 'ade::ui::asset', args: { kind: 'script', path: 'notes/page.js' } }, 'notes::ui-content')
    await expect.poll(async () => (await get()).pageOwners, { timeout: 40_000 }).toMatchObject({ 'ext:notes': 'chat' })
    const owners = (await get()).pageOwners
    console.log('TRY owners', JSON.stringify(owners))
    expect(owners).not.toHaveProperty('ext:board')
  })
  await step('2 opened for a chat, it stands beside that chat', async () => {
    const opened = await open('ext:notes', root)
    console.log('TRY opened', JSON.stringify(opened))
    expect(opened.placement).toBe('chat_panel')
    await expect(notes).toBeVisible({ timeout: 20_000 })
    await shot('1-beside-its-chat')
  })
  await step('3 not beside another one', async () => {
    await pick(page, 'Elsewhere', other)
    await expect(notes).toHaveCount(0)
    await shot('2-another-chat')
  })
  await step('4 a page that says nothing is every chat’s, as before', async () => {
    const opened = await open('ext:board', other)
    console.log('TRY opened', JSON.stringify(opened))
    expect(opened.placement).not.toBe('chat_panel')
    await expect(board).toBeVisible({ timeout: 20_000 })
    await pick(page, stack.ready.session.title, root)
    await expect(board).toBeVisible()
    await expect(notes).toBeVisible()
    await shot('3-both')
  })
  await step('5 after the worker and the browser are gone, it is still known', async () => {
    await page.goto('about:blank')
    await sdk.shutdown()
    expect((await open('ext:notes', other)).placement).toBe('chat_panel')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps owner', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('traces: two chats, two different Traces', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  page.setDefaultTimeout(15_000)
  const { failed, shot, step } = steps(page, 'traces')
  const root = stack.ready.session.id
  const search = page.getByLabel('search traces')
  const own = async () => {
    await page.locator('[data-pane-split-trigger]:visible').last().click()
    await page.getByRole('menuitemcheckbox', { name: 'Show in every chat' }).click()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(800)
  }
  const done = stack.waitForTurnCompleted()
  await stack.send()
  await done
  const other = ((await stack.invoke('session::create', { title: 'Slow pages' })) as { session_id: string }).session_id
  await openSession(page, stack)
  await expect(search).toBeVisible({ timeout: 30_000 })

  await step("1 the first chat's own Traces: a search and the waterfall", async () => {
    await own()
    await search.fill('harness')
    const waterfall = page.getByRole('tab', { name: /waterfall/i }).or(page.getByRole('button', { name: /waterfall/i }))
    if (await waterfall.first().isVisible()) await waterfall.first().click()
    await page.waitForTimeout(1_500)
    await shot('1-first-chat')
  })
  await step('2 the second chat gets one of its own, with another search', async () => {
    await pick(page, 'Slow pages', other)
    await shot('2-before')
    expect(await search.count()).toBe(0)
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog')
    await palette.getByRole('textbox').fill('traces')
    await palette.getByRole('button', { name: /traces/i }).first().click()
    await expect(search).toHaveValue('')
    await own()
    await search.fill('browser')
    await page.waitForTimeout(1_500)
    await shot('2-second-chat')
  })
  await step('3 back in the first one it is as it was left', async () => {
    await pick(page, stack.ready.session.title, root)
    await expect(search).toHaveCount(1)
    await expect(search).toHaveValue('harness')
    await shot('3-first-chat-again')
  })
  await step('4 and in the second', async () => {
    await pick(page, 'Slow pages', other)
    await expect(search).toHaveValue('browser')
  })
  await step('5 both after a reload', async () => {
    await page.reload()
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2_000)
    await pick(page, stack.ready.session.title, root)
    await expect(search).toHaveValue('harness', { timeout: 20_000 })
    await pick(page, 'Slow pages', other)
    await expect(search).toHaveValue('browser')
    await shot('5-after-a-reload')
  })
  await step('6 side by side', async () => {
    await stack.invoke('ade::workspace::open', { screen: 'chat', session_id: root })
    await page.waitForTimeout(2_500)
    console.log('TRY searches', JSON.stringify(await search.evaluateAll((all) => all.map((field) => (field as HTMLInputElement).value))))
    await shot('6-side-by-side')
    await expect(search).toHaveCount(2)
  })
  console.log('TRY failed steps traces', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('range: a time range goes on listing new traces', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'range')
  await openSession(page, stack)
  const traces = page.locator('[data-workspace-pane-id]').filter({ has: page.getByLabel('search traces') })
  const rows = traces.locator('[data-trace-row-id]')
  const run = (key: string) => stack.invoke('state::set', { scope: 'range', key, value: 1 })
  const newest = () => rows.first().getAttribute('data-trace-row-id')
  await step('1 every trace of the last 15 minutes', async () => {
    const all = traces.getByLabel('show all sessions')
    if (await all.isVisible()) await all.click()
    await traces.getByLabel('switch traces view').click()
    await page.getByRole('menuitemradio', { name: 'All traces' }).click()
    await run('before')
    await traces.getByLabel('search traces').fill('state::set')
    await expect(rows.first()).toBeVisible({ timeout: 20_000 })
    await traces.getByLabel('more filters').click()
    await page.getByLabel('time range').click()
    await page.getByRole('option', { name: 'Last 15 minutes' }).click()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(3_000)
    await expect(rows.first()).toBeVisible()
    await shot('1-picked')
  })
  await step('2 one that starts after it was picked is listed', async () => {
    const was = await newest()
    await run('after')
    await expect.poll(newest, { timeout: 20_000 }).not.toBe(was)
    await shot('2-new-one')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps range', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('whose: with two chats side by side a panel says whose it is', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'whose')
  const root = stack.ready.session.id
  await stack.invoke('session::patch-meta', { session_id: root, set: { title: 'Fix the login' } })
  const { session_id: other } = (await stack.invoke('session::create', { title: 'Write the docs' })) as { session_id: string }
  await openSession(page, stack)
  const owners = () => page.locator('[data-pane-owner]:visible').allInnerTexts()
  const open = (chat: string) => stack.invoke('ade::workspace::open', { screen: 'ext:ide', belongs_to: 'chat', conversation_id: chat })
  await step('1 one chat: nothing to tell apart', async () => {
    await open(root)
    await expect(panes(page)).toHaveCount(3, { timeout: 30_000 })
    expect(await owners()).toEqual([])
  })
  await step('2 two chats: each panel has its name', async () => {
    await open(other)
    await stack.invoke('ade::workspace::open', { screen: 'chat', session_id: other })
    await expect.poll(async () => (await owners()).length, { timeout: 20_000 }).toBe(2)
    const names = (await owners()).map((text) => text.replace(/\s+/g, ' ').trim()).sort()
    console.log('TRY owners', JSON.stringify(names))
    expect(names[1]).toContain('Write the docs')
    await shot('2-two-chats')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps whose', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('closed: the key opens a closed panel and fills the workspace', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'closed')
  await openSession(page, stack)
  const shown = () => page.locator('[data-workspace-pane-id]:visible')
  const chat = page.locator('[data-workspace-pane-id]').filter({ has: page.locator('[data-chat-session-id]') })
  const traces = page.locator('[data-workspace-pane-id]').filter({ has: page.getByLabel('search traces') })
  const key = () => page.keyboard.press('Alt+Shift+E')
  await step('1 closed, only the chat is left', async () => {
    await expect(panes(page)).toHaveCount(2, { timeout: 20_000 })
    await traces.getByLabel('search traces').fill('login')
    await page.waitForTimeout(800)
    await traces.getByRole('button', { name: /^close/i }).first().click()
    await expect(panes(page)).toHaveCount(1, { timeout: 10_000 })
    await shot('1-chat-alone')
  })
  await step('2 the key opens it, large, also from the message box', async () => {
    await chat.locator('[contenteditable=true], textarea').first().click()
    await page.keyboard.type('half a sentence')
    await key()
    await expect(panes(page)).toHaveCount(2, { timeout: 15_000 })
    await expect(shown()).toHaveCount(1)
    await expect(traces.getByLabel('search traces')).toBeVisible()
    const box = await traces.boundingBox()
    console.log('TRY width', Math.round(box?.width ?? 0))
    expect(box?.width ?? 0).toBeGreaterThan(1500)
    await shot('2-opened-large')
  })
  await step('3 the same key shows both, with what was typed', async () => {
    await key()
    await expect(shown()).toHaveCount(2)
    await expect(chat).toContainText('half a sentence')
    console.log('TRY widths', JSON.stringify(await widths(page)))
    await shot('3-both')
  })
  await step('4 a new workspace tab with a chat alone: an empty panel, and the page picked in it stays large', async () => {
    const { tabs } = (await stack.invoke('ade::workspace::list', {})) as { tabs: unknown[] }
    console.log('TRY tabs', tabs.length)
    await stack.invoke('ade::workspace::open', { screen: 'chat', session_id: stack.ready.session.id, placement: 'new-tab' })
    await expect(shown()).toHaveCount(1, { timeout: 15_000 })
    await page.waitForTimeout(1_000)
    await key()
    await expect(panes(page)).toHaveCount(2, { timeout: 15_000 })
    await expect(shown()).toHaveCount(1)
    await shot('4-empty-large')
    await shown().getByText('Traces', { exact: true }).first().click()
    await expect(traces.getByLabel('search traces')).toBeVisible({ timeout: 15_000 })
    await expect(shown()).toHaveCount(1)
    await shot('5-picked')
  })
  await step('5 with the page open in another workspace tab, it still opens beside this chat', async () => {
    const tab = page.getByRole('tab')
    console.log('TRY strip', JSON.stringify(await tab.allInnerTexts()))
    await tab.first().click()
    await page.waitForTimeout(1_000)
    await expect(panes(page)).toHaveCount(2)
    await traces.getByRole('button', { name: /^close/i }).first().click()
    await expect(panes(page)).toHaveCount(1, { timeout: 10_000 })
    await key()
    await expect(panes(page)).toHaveCount(2, { timeout: 15_000 })
    await expect(shown()).toHaveCount(1)
    await expect(tab.first()).toHaveAttribute('aria-selected', 'true')
    await shot('6-this-tab')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps closed', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('stays: a page closed beside a chat stays closed, its sub-agent keeps it', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'stays')
  const root = stack.ready.session.id
  const { session_id: sub } = (await stack.invoke('session::create', { title: 'Researcher', metadata: { parent_session_id: root } })) as { session_id: string }
  const open = (chat: string) => stack.invoke('ade::workspace::open', { screen: 'ext:ide', conversation_id: chat })
  const idePane = page.locator('[data-workspace-pane-id]').filter({ hasText: 'What are we working on?' })
  const line = page.getByRole('button', { name: /has .* open$/ })
  const stored = async () => {
    const got = (await stack.invoke('ade::workspace::get', {})) as { value: Record<string, Record<string, unknown>> }
    return { panels: Object.keys(got.value.chatPanels ?? {}), closed: Object.fromEntries(Object.entries((got.value.chatClosedPages ?? {}) as Record<string, { pages: string[] }>).map(([id, { pages }]) => [id, pages])) }
  }
  const close = () => idePane.getByRole('button', { name: /^close/i }).first().click()
  await openSession(page, stack)
  await expect(async () => void (await stack.invoke('shell::pty::sessions', {}))).toPass({ timeout: 90_000, intervals: [1_000] })
  const focused = () => page.evaluate(() => document.activeElement?.closest('[data-workspace-pane-id]')?.textContent?.includes('What are we working on?') ?? false)
  await step('1 the sub-agent has a page beside the chat, closing it leaves it there', async () => {
    await open(sub)
    await expect(idePane).toHaveCount(1, { timeout: 30_000 })
    await expect(line).toHaveCount(0)
    await close()
    await expect(idePane).toHaveCount(0, { timeout: 10_000 })
    await expect(line).toHaveText(/Researcher has IDE open/)
    await expect.poll(stored).toEqual({ panels: [sub], closed: { [root]: ['ext:ide'] } })
    await shot('1-closed')
  })
  await step('2 after a reload it is the same, and one click brings it back', async () => {
    await page.reload()
    await openSession(page, stack)
    await expect(line).toHaveCount(1, { timeout: 20_000 })
    await expect(idePane).toHaveCount(0)
    await line.click()
    await expect(idePane).toHaveCount(1, { timeout: 15_000 })
    await expect(line).toHaveCount(0)
    await expect.poll(focused).toBe(true)
    await shot('2-back')
  })
  await step('3 the chat closes its own, and the sub-agent\'s does not come up', async () => {
    await open(root)
    await expect.poll(async () => (await stored()).panels.length).toBe(2)
    await page.waitForTimeout(1_500)
    await expect(idePane).toHaveCount(1)
    await close()
    await expect(idePane).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(1_500)
    await expect(idePane).toHaveCount(0)
    await expect(line).toHaveCount(1)
    await expect.poll(stored).toEqual({ panels: [sub], closed: { [root]: ['ext:ide'] } })
    await shot('3-own-closed')
  })
  await step('4 on a phone the line brings the page onto the screen', async () => {
    await page.setViewportSize({ width: 390, height: 800 })
    await page.waitForTimeout(1_000)
    await expect(line).toBeVisible()
    await shot('4-phone')
    await line.click()
    await expect(idePane.filter({ visible: true })).toHaveCount(1, { timeout: 15_000 })
    await expect.poll(focused).toBe(true)
    await shot('5-phone-back')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps stays', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('contract: the open function as the engine hands it to an agent', async ({ stack }) => {
  const info = await stack.invoke('engine::functions::info', { function_id: 'ade::workspace::open' })
  mkdirSync(PICS, { recursive: true })
  writeFileSync(path.join(PICS, 'contract.json'), JSON.stringify(info, null, 1))
  expect(JSON.stringify(info)).toContain('opening traces one by one')
  expect(JSON.stringify(info)).toContain('To show several, leave it out')
  expect(JSON.stringify(info)).toContain('A trace is a whole message of theirs')
  expect(JSON.stringify(info)).not.toContain('"worker":')
})

test("rows: a filtered list says what the person wrote", async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  page.setDefaultTimeout(15_000)
  const { failed, shot, step } = steps(page, 'rows')
  const root = stack.ready.session.id
  const done = stack.waitForTurnCompleted()
  await stack.send()
  await done
  console.log('TRY sent', JSON.stringify(stack.ready.send).slice(0, 400))
  const list = (await stack.invoke('engine::traces::list', { attributes: [['iii.session.id', root]], search_all_spans: true, limit: 20 })) as { traces?: { name?: string; service_name?: string; status?: string; trace_tags?: Record<string, unknown> }[] }
  const rows = (list.traces ?? []).map(({ name, service_name, status, trace_tags }) => ({ name, service_name, status, message: trace_tags?.['iii.tag.message'] }))
  console.log('TRY traces', JSON.stringify(rows).slice(0, 1500))
  await openSession(page, stack)
  const filter = async (id: string, traces: Record<string, unknown>) => {
    const got = (await stack.invoke('ade::workspace::get', {})) as { value: Record<string, any> }
    // As the worker leaves it with the chat's own panel (`chat_panels::ask`).
    got.value.chatPanels = { [root]: { at: Date.now(), panels: [{ id: 'try-traces', screen: 'traces', size: 0.5, side: 'right', asks: { id, traces } }] } }
    await stack.invoke('ade::workspace::set', { value: got.value, expected_revision: got.value.revision ?? 0 })
  }
  await step('1 the row carries the message, not the function', async () => {
    await expect(async () => filter('one', { operation: 'harness::' })).toPass({ timeout: 20_000 })
    await expect(page.getByText('Filtered by the agent:')).toBeVisible()
    await page.waitForTimeout(3_000)
    await shot('1-filtered')
    const message = String(rows.find((row) => row.message)?.message ?? '')
    expect(message).not.toBe('')
    const panel = page.locator('[data-workspace-pane-id]').filter({ hasText: 'Filtered by the agent:' })
    await expect(panel.getByText(message.slice(0, 20)).first()).toBeVisible()
  })
  console.log('TRY failed steps rows', JSON.stringify(failed))
  expect(failed).toEqual([])
})

/** Three web pages of the chat, in its browser panel. The stack stops a minute
 * after it has started, so each try is a short one of its own. */
async function rowOf(page: Page, stack: Stack, name: string, pages: string[]) {
  const { ide, site, home, at } = await start(page, stack)
  const { failed, step } = steps(page, name)
  const browser: ChildProcess = worker(stack, 'browser', home)
  const root = stack.ready.session.id
  const ready = (call: () => Promise<unknown>) =>
    expect(async () => void (await call())).toPass({ timeout: 30_000, intervals: [500] })
  const shot = async (title: string) => {
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(350)
      await page.screenshot({ path: `${PICS}/${name}-${title}-${colorScheme}.png` })
    }
  }
  const all = page.locator('[data-row-tab]:visible')
  const tab = (title: string) => all.filter({ has: page.getByText(title, { exact: true }) })
  const names = () =>
    all.evaluateAll((list) =>
      list.map((one) => `${one.querySelector('bdi')?.textContent}${one.getAttribute('aria-selected') === 'true' ? '*' : ''}`),
    )
  const row = async (expected: string[]) => {
    await expect.poll(names, { timeout: 8_000 }).toEqual(expected)
    console.log('TRY row', JSON.stringify(await names()))
  }
  await openSession(page, stack)
  await ready(() => stack.invoke('browser::sessions::list', {}))
  await ready(() => stack.invoke('shell::pty::sessions', {}))
  for (const title of pages)
    await stack.invoke('browser::sessions::start', { url: at(title), conversation_id: root, preview: false })
  await stack.invoke('ade::workspace::open', { screen: 'ext:browser', conversation_id: root })
  await expect(all).toHaveCount(pages.length, { timeout: 15_000 })
  const end = () => {
    for (const process of [browser, ide]) process.kill('SIGTERM')
    site.close()
    console.log(`TRY failed steps ${name}`, JSON.stringify(failed))
    expect(failed).toEqual([])
  }
  return { root, step, shot, all, tab, names, row, end }
}

test('row: one row, its keys, its menu and a new page', async ({ page, stack }) => {
  const long = 'A very long page name about plums, jam and the weather on Sunday'
  const { step, shot, tab, names, row, end } = await rowOf(page, stack, 'row', ['Pears', 'Quinces', long])
  const order = (await names()).map((name) => name.replace('*', ''))
  const on = (at: number) => order.map((name, index) => (index === at ? `${name}*` : name))
  await step('1 no strip or header of the page below it', async () => {
    expect([...order].sort()).toEqual([long, 'Pears', 'Quinces'].sort())
    await expect(page.locator('.br-ui-tab')).toHaveCount(0)
    const panel = page.locator('[data-workspace-pane-id]').filter({ has: page.locator('.br-ui-browser') })
    await expect(panel.getByRole('button', { name: 'Close panel', exact: true })).toHaveCount(1)
    await expect(panel.getByText('Browser', { exact: true })).toHaveCount(0)
  })
  await step('2 a click shows the page, the arrow keys too', async () => {
    await tab(order[1]).click()
    await row(on(1))
    await tab(order[1]).focus()
    await page.keyboard.press('ArrowRight')
    await row(on(2))
    expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('tab')
    await page.keyboard.press('Home')
    await row(on(0))
    await shot('1-one-row')
  })
  await step('3 the right-click menu', async () => {
    await tab(order[0]).click({ button: 'right' })
    await expect(page.getByRole('menuitem')).toHaveText(['Close', 'Close others', 'Close to the right', 'Copy address'])
    await shot('2-menu')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitem')).toHaveCount(0)
  })
  await step('4 a new page from the +', async () => {
    await page.getByRole('button', { name: 'New page', exact: true }).click()
    await row([...order, 'New tab*'])
  })
  end()
})

test('rowide: beside the IDE, and closing', async ({ page, stack }) => {
  // Cmd+P is the IDE's own key on a Mac only. Elsewhere it is Alt+P, the console's, from anywhere.
  await page.addInitScript(() => {
    const agent = navigator.userAgent.replace(/\([^)]*\)/, '(Macintosh; Intel Mac OS X 10_15_7)')
    Object.defineProperty(navigator, 'userAgent', { get: () => agent })
  })
  const { root, step, shot, all, tab, end } = await rowOf(page, stack, 'rowide', ['Pears', 'Quinces'])
  await stack.invoke('ade::workspace::open', { screen: 'ext:ide', conversation_id: root })
  const quickOpen = page.locator('.shui-quick-open:visible')
  await step('1 both in one row', async () => {
    await expect(tab('IDE')).toHaveCount(1, { timeout: 15_000 })
    await expect(all).toHaveCount(3)
    await tab('Pears').click()
    await expect(tab('Pears')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.br-ui-browser:visible')).toHaveCount(1)
    await shot('1-beside-the-ide')
  })
  await step("2 Cmd+P opens the IDE's file search in the IDE only", async () => {
    expect(await page.evaluate(() => navigator.userAgent)).toContain('Mac')
    await tab('Pears').focus()
    await page.keyboard.press('Meta+p')
    await page.waitForTimeout(600)
    await expect(quickOpen).toHaveCount(0)
    await tab('IDE').click()
    await expect(tab('IDE')).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('button', { name: /Go to file/ }).first().focus()
    await page.keyboard.press('Meta+p')
    await expect(quickOpen).toHaveCount(1, { timeout: 4_000 })
    await page.keyboard.press('Escape')
    await expect(quickOpen).toHaveCount(0)
  })
  await step('3 an agent closes a page: the row follows, the panel stays', async () => {
    const { sessions } = (await stack.invoke('browser::sessions::list', {})) as { sessions: { session_id: string; title?: string }[] }
    const quinces = sessions.find(({ title }) => title === 'Quinces')
    await stack.invoke('browser::sessions::stop', { session_id: quinces?.session_id })
    await expect(tab('Quinces')).toHaveCount(0, { timeout: 8_000 })
    await expect(all).toHaveCount(2)
  })
  await step('4 the person closes the last one: its page goes, the IDE stays', async () => {
    await tab('Pears').hover()
    await tab('Pears').getByRole('button', { name: /^Close / }).click()
    await expect(page.locator('.br-ui-browser')).toHaveCount(0, { timeout: 8_000 })
    // The screen changes first, the stored layout a moment later.
    const gone = Date.now()
    const stored = async () =>
      JSON.stringify(((await stack.invoke('ade::workspace::list', { conversation_id: root })) as { chat_panels: unknown }).chat_panels)
    await expect.poll(stored, { timeout: 8_000, intervals: [50] }).not.toContain('ext:browser')
    console.log('TRY open', await stored(), `stored ${Date.now() - gone} ms after the screen`)
    expect(await stored()).toContain('ext:ide')
    await page.waitForTimeout(1_000)
    expect(await stored()).not.toContain('ext:browser')
  })
  end()
})

test('rowphone: at the width of a phone, and after a reload', async ({ page, stack }) => {
  const { step, shot, all, tab, end } = await rowOf(page, stack, 'rowphone', ['Pears', 'Quinces'])
  await step('1 after a reload', async () => {
    await page.reload()
    await expect(page.locator('[data-chat-session-id]')).toHaveCount(1, { timeout: 20_000 })
    // Not `openSession`: with three panels the chat list folds away after the click.
    await page
      .getByRole('button', { name: `open ${stack.ready.session.title}`, exact: true })
      .getByText(stack.ready.session.title, { exact: true })
      .click({ position: { x: 4, y: 4 } })
    await expect(page.locator(`[data-chat-session-id="${stack.ready.session.id}"]`)).toBeVisible()
    await expect(all).toHaveCount(2, { timeout: 20_000 })
    await expect(page.locator('.br-ui-tab')).toHaveCount(0)
  })
  await step('2 on a phone', async () => {
    await page.setViewportSize({ width: 412, height: 860 })
    await page.waitForTimeout(800)
    await page.getByRole('button', { name: 'show panel 2', exact: true }).click()
    await expect(all.first()).toBeInViewport({ timeout: 8_000 })
    await page.waitForTimeout(800)
    await expect(all).toHaveCount(2)
    await shot('1-phone')
  })
  await step('3 a finger sees the close of every tab, and it closes', async () => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
    console.log('TRY touch screen', coarse)
    if (!coarse) return
    await page.waitForTimeout(400)
    await shot('2-touch')
    // Every tab fits: nothing may fade at the row's end.
    const strip = page.locator('[role="tablist"]').filter({ has: all.first() })
    await expect(strip).toHaveCount(1)
    await expect(strip).not.toHaveAttribute('data-overflow-end', /.*/)
    for (const title of ['Pears', 'Quinces']) {
      const close = tab(title).getByRole('button', { name: `Close ${title}`, exact: true })
      await expect(close).toBeInViewport()
      expect(await close.evaluate((one) => getComputedStyle(one.parentElement as Element).opacity)).toBe('1')
    }
    await tab('Quinces').getByRole('button', { name: 'Close Quinces', exact: true }).click()
    await expect(all).toHaveCount(1, { timeout: 8_000 })
  })
  end()
})
