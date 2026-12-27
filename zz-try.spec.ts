import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1600, height: 900 } })
test.setTimeout(420_000)

const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
type Stack = Parameters<typeof openSession>[1]
interface Tab {
  session_id: string
  conversation_id?: string
}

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
const strip = (page: Page) => browserPage(page).locator('.br-ui-tab')
const panes = (page: Page) => page.locator('[data-workspace-pane-id]')
/** Each pane's share of the window, in per cent. */
const widths = (page: Page) =>
  panes(page).evaluateAll((all) =>
    all.map((pane) =>
      Math.round((pane.getBoundingClientRect().width / window.innerWidth) * 100),
    ),
  )

test('panels: a chat and its sub-agent', async ({ page, stack }) => {
  const { ide, site, home, at } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'panels')
  let browser: ChildProcess = worker(stack, 'browser', home)
  const root = stack.ready.session.id
  const make = async (title: string, metadata: Record<string, unknown> = {}) =>
    ((await stack.invoke('session::create', { title, metadata })) as { session_id: string }).session_id
  const tabs = async () =>
    ((await stack.invoke('browser::sessions::list', {})) as { sessions: Tab[] }).sessions
  const startTab = async (name: string, chat: string) =>
    ((await stack.invoke('browser::sessions::start', {
      url: at(name),
      conversation_id: chat,
      preview: false,
    })) as Tab).session_id
  const open = (screen: string, chat: string) =>
    stack.invoke('ade::workspace::open', { screen, conversation_id: chat }) as Promise<{ placement: string }>
  const ready = (call: () => Promise<unknown>) =>
    expect(async () => void (await call())).toPass({ timeout: 90_000, intervals: [1_000] })
  /** The chat in the first column, from the sidebar. */
  const pick = async (title: string, id: string) => {
    const row = page.getByRole('button', { name: `open ${title}`, exact: true }).first()
    await row.getByText(title, { exact: true }).click({ position: { x: 4, y: 4 } })
    await expect(page.locator(`[data-chat-session-id="${id}"]`).first()).toBeVisible()
  }

  await openSession(page, stack)
  await ready(tabs)
  await ready(() => stack.invoke('shell::pty::sessions', {}))
  const sub = await make('Researcher', { parent_session_id: root })
  const other = await make('Elsewhere')

  await step("1 the sub-agent's browser stands beside its chat", async () => {
    await startTab('Sub notes', sub)
    expect((await open('ext:browser', sub)).placement).toBe('chat_panel')
    await expect(browserPage(page)).toHaveCount(1, { timeout: 30_000 })
    await expect(strip(page)).toHaveText(['Sub notes'], { timeout: 30_000 })
    expect((await tabs()).map((tab) => tab.conversation_id)).toEqual([sub])
    await shot('1-sub-agents-browser')
  })
  await step("2 the chat's own browser has that tab, marked, and is the only one", async () => {
    await startTab('Own page', root)
    await open('ext:browser', root)
    await expect(strip(page)).toHaveCount(2, { timeout: 30_000 })
    await expect(browserPage(page)).toHaveCount(1)
    const mark = page.locator('.br-ui-tab-part')
    await expect(mark).toHaveCount(1)
    await expect(mark).toHaveAttribute('aria-label', 'From a sub-agent')
    await expect(strip(page).filter({ has: mark })).toHaveText('Sub notes')
    await shot('2-own-browser')
  })
  await step("3 the sub-agent's IDE stands beside it, without its browser, and the chat keeps its room", async () => {
    await open('ext:ide', sub)
    await expect(page.locator('.shell-ui-root, [data-iii-ui="ide"]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1_200)
    await expect(browserPage(page)).toHaveCount(1)
    const all = await widths(page)
    console.log('TRY widths with three panels', JSON.stringify(all))
    expect(all[0]).toBeGreaterThan(14)
    await shot('3-sub-agents-ide')
  })
  await step('4 the person opens the IDE for the chat, and the controls are not locked', async () => {
    const before = await panes(page).evaluateAll((all) => all.map((pane) => pane.getAttribute('data-workspace-pane-id')))
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog')
    await palette.getByRole('textbox').fill('>open the ide')
    await palette.getByRole('button', { name: /Open the IDE/ }).first().click()
    await page.waitForTimeout(1_500)
    const after = await panes(page).evaluateAll((all) => all.map((pane) => pane.getAttribute('data-workspace-pane-id')))
    console.log('TRY panes', JSON.stringify({ before, after, widths: await widths(page) }))
    await shot('4-own-ide')
    await page.evaluate(() => {
      window.location.hash = '#/workers'
    })
    await expect(page.locator('[data-workspace-pane-id] [aria-label="workers"]')).toBeVisible({ timeout: 8_000 })
    await shot('4-workers-opened-after-it')
  })
  await step('5 beside the sub-agent only its own', async () => {
    await pick('Researcher', sub)
    await page.waitForTimeout(1_500)
    await shot('5-beside-the-sub-agent')
    const own = (await stack.invoke('ade::workspace::list', { conversation_id: sub })) as {
      chat_panels: { screen: string; tabs?: string[] }[]
    }
    console.log('TRY its panels', JSON.stringify(own.chat_panels))
    expect(own.chat_panels.flatMap((panel) => [panel.screen, ...(panel.tabs ?? [])]).sort()).toEqual(['ext:browser', 'ext:ide'])
    await page.getByRole('tab', { name: /browser/i }).first().click()
    await expect(strip(page)).toHaveText(['Sub notes'])
    await expect(page.locator('.br-ui-tab-part')).toHaveCount(0)
    await shot('5-its-browser')
  })
  await step('6 another chat has none of it, and the first one gets it back', async () => {
    await pick('Elsewhere', other)
    await expect(browserPage(page)).toHaveCount(0)
    await shot('6-elsewhere')
    await pick(stack.ready.session.title, root)
    await expect(async () => {
      const panels = (await stack.invoke('ade::workspace::list', { conversation_id: root })) as { chat_panels: unknown[] }
      expect(panels.chat_panels.length).toBeGreaterThan(0)
    }).toPass()
    await page.waitForTimeout(1_000)
    await shot('6-back')
  })
  await step("7 a tab of a chat nobody knows says so under 'All tabs'", async () => {
    await startTab('Lost page', 'never-sent')
    if ((await browserPage(page).count()) === 0) await page.getByRole('tab', { name: /browser/i }).first().click()
    await page.getByRole('button', { name: /^All tabs/ }).click({ timeout: 30_000 })
    await strip(page).filter({ hasText: 'Lost page' }).click()
    await expect(browserPage(page)).toContainText('From a chat that was deleted or never sent')
    await shot('7-lost')
    await page.getByRole('button', { name: 'Back to this chat' }).click()
    await expect(browserPage(page)).not.toContainText('deleted or never sent')
  })
  await step('8 after a restart of the browser worker and a reload', async () => {
    const before = (await tabs()).map((tab) => tab.conversation_id).sort()
    browser.kill('SIGTERM')
    await new Promise((done) => browser.once('exit', done))
    browser = worker(stack, 'browser', home)
    await ready(tabs)
    expect((await tabs()).map((tab) => tab.conversation_id).sort()).toEqual(before)
    await page.reload()
    await expect(page.locator('[data-chat-session-id]').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(3_000)
    await shot('8-after-both')
  })
  for (const process of [browser, ide]) process.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps panels', JSON.stringify(failed))
  expect(failed).toEqual([])
})

test('phone: a page opened by its address', async ({ page, stack }) => {
  const { ide, site } = await start(page, stack)
  const { failed, shot, step } = steps(page, 'phone')
  await openSession(page, stack)
  await page.setViewportSize({ width: 390, height: 844 })
  const chat = page.locator('[data-chat-session-id]').first()
  await step('1 the chat is on screen', async () => {
    await expect(chat).toBeInViewport()
    await shot('1-chat')
  })
  await step('2 an agent opens a page: the chat stays', async () => {
    await expect(async () => {
      await stack.invoke('shell::pty::sessions', {})
    }).toPass({ timeout: 60_000 })
    await stack.invoke('ade::workspace::open', { screen: 'ext:ide', conversation_id: stack.ready.session.id })
    await page.waitForTimeout(2_000)
    await expect(chat).toBeInViewport()
    await shot('2-agent')
  })
  await step('3 an address opens its page in front', async () => {
    await page.evaluate(() => {
      window.location.hash = '#/workers'
    })
    await expect(page.locator('[aria-label="workers"]').first()).toBeInViewport({ timeout: 8_000 })
    await expect(chat).not.toBeInViewport()
    await shot('3-workers')
  })
  await step('4 iii started with an address', async () => {
    await page.goto('about:blank')
    await page.goto(`${stack.consoleUrl.replace(/#.*$/, '')}#/traces-v2`)
    await page.waitForTimeout(4_000)
    await expect(page.locator('[data-chat-session-id]').first()).not.toBeInViewport()
    await shot('4-traces')
  })
  ide.kill('SIGTERM')
  site.close()
  console.log('TRY failed steps phone', JSON.stringify(failed))
  expect(failed).toEqual([])
})
