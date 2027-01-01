import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page, TestInfo } from '@playwright/test'
import {
  expect,
  expectPassingResult,
  type HarnessStack,
  openSession,
  test,
} from './harness-stack'

test.use({ scenario: 'streamed-text' })

// This proof runs only on a runner. Keep the disposable vault and its keys
// outside the browser artifacts and give each stack a different home.
async function startWorker(
  stack: HarnessStack,
  children: ChildProcess[],
  home: string,
  worker: string,
  ready: string,
) {
  const bin = process.env.MCP_BIN_DIR
  if (!bin || process.env.GITHUB_ACTIONS !== 'true') {
    throw new Error('The runner must supply the proof binaries')
  }
  const url = stack.ready.engine_url
  const cwd = join(home, worker)
  await mkdir(cwd)
  const child = spawn(join(bin, worker), ['--url', url], {
    cwd,
    env: {
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      III_URL: url,
      III_ENGINE_WS_URL: url,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  children.push(child)
  await once(child, 'spawn')
  await expect
    .poll(async () => {
      if (child.exitCode !== null) throw new Error(`${worker} stopped`)
      return stack.invoke(ready, {}).then(
        () => true,
        () => false,
      )
    })
    .toBe(true)
}

async function stopWorkers(children: ChildProcess[]) {
  for (const child of children.reverse()) {
    if (!child.pid || child.exitCode !== null || child.signalCode) continue
    const closed = once(child, 'close')
    child.kill('SIGTERM')
    await closed
  }
}

async function project(page: Page, name: string) {
  await page.getByRole('button', { name: `Edit project ${name}` }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit project' })
  await dialog.getByRole('button', { name: 'Show skills and servers' }).click()
  return dialog
}

async function connection(dialog: Locator, name: string, width: number) {
  const next = dialog.page().context().waitForEvent('page')
  await dialog.getByRole('link', { name, exact: true }).click()
  const tab = await next
  await tab.setViewportSize({ width, height: width === 390 ? 844 : 900 })
  await expect(tab).toHaveURL(/#\/worker\/mcp-client\/mcp-client-servers\?/)
  await expect(tab.locator('input[data-field="name"]')).toBeVisible()
  return tab
}

async function pictures(tab: Page, info: TestInfo, action: string) {
  const width = tab.viewportSize()?.width
  const field = tab.locator(
    action === 'add' ? '[data-field="project"]' : 'input[data-field="name"]',
  )
  await field.scrollIntoViewIfNeeded()
  await expect(field).toBeInViewport({ ratio: 1 })
  await tab.evaluate(() => document.fonts.ready.then(() => undefined))
  for (const theme of ['light', 'dark'] as const) {
    await tab.emulateMedia({ colorScheme: theme })
    await expect(tab.locator('html')).toHaveAttribute('data-theme', theme)
    await tab.screenshot({
      path: info.outputPath(`${action}-${width}-${theme}.png`),
      animations: 'disabled',
    })
  }
}

async function save(tab: Page) {
  const button = { name: 'Save', exact: true }
  await tab.locator('.mcp-ui-save-bar').getByRole('button', button).click()
  const confirm = tab.getByRole('alertdialog', { name: 'Save books?' })
  await expect(confirm).toContainText('fake-mcp-stdio')
  await confirm.getByRole('button', button).click()
  await expect(tab.locator('.mcp-ui-save-bar')).toHaveCount(0)
  await expect(
    tab.getByText('The server is saved', { exact: true }),
  ).toHaveCount(0)
  await tab.close()
}

async function checkScope(stack: HarnessStack) {
  await expect
    .poll(() => stack.invoke('harness::chat-settings::get', {}))
    .toMatchObject({ tools: { servers: { books: false } } })
  const { projects } = (await stack.invoke('harness::projects::list', {
    version: 2,
  })) as {
    projects: {
      id: string
      name: string
      tools?: { servers?: Record<string, boolean> }
    }[]
  }
  const payments = projects.find((p) => p.name === 'Payments')
  const reports = projects.find((p) => p.name === 'Reports')
  if (!payments || !reports) throw new Error('Expected both projects')
  expect(payments.tools?.servers?.books).toBe(true)
  expect(reports.tools?.servers?.books).toBeUndefined()
  return { payments, reports }
}

// Each scripted stack has one generation. Give each project a fresh run so
// the verbose status proves the effective switches of an actual turn in both.
for (const width of [1280, 390]) {
  const here = width === 1280
  test(`add and edit a server at ${width}px, then run in ${here ? 'Payments' : 'Reports'}`, async ({
    page,
    stack,
  }, info) => {
    const home = await mkdtemp(join(tmpdir(), 'project-mcp-'))
    const children: ChildProcess[] = []
    try {
      await startWorker(stack, children, home, 'secrets', 'secrets::status')
      await startWorker(
        stack,
        children,
        home,
        'mcp-client',
        'mcp-client::servers::list',
      )
      for (const name of ['Payments', 'Reports']) {
        const folder = join(stack.ready.run_root, name)
        await mkdir(folder)
        await stack.invoke('harness::projects::create', {
          name,
          color: name === 'Payments' ? 'teal' : 'blue',
          folders: [folder],
        })
      }
      await page.setViewportSize({ width: 1280, height: 900 })
      await openSession(page, stack)
      await page.evaluate(() => {
        window.location.hash = '#/configuration'
      })
      const dialog = await project(page, 'Payments')
      const add = await connection(dialog, 'Add an MCP server', width)
      await expect(add.locator('[data-field="project"]')).toHaveText(
        'Only Payments',
      )
      await add.locator('input[data-field="name"]').fill('books')
      await add.getByRole('button', { name: 'stdio', exact: true }).click()
      await add.locator('input[data-field="command"]').fill('fake-mcp-stdio')
      await pictures(add, info, 'add')
      await save(add)
      await checkScope(stack)
      await expect
        .poll(() => stack.invoke('mcp-client::servers::list', {}))
        .toMatchObject({
          servers: [
            { name: 'books', state: 'ready', manual: true, approved: true },
          ],
        })
      await expect
        .poll(() =>
          stack.invoke('mcp::books::echo', { text: 'hello' }).catch(() => null),
        )
        .toMatchObject({ content: [{ type: 'text', text: 'hello' }] })

      // Reopen after registration so this is a new read of the worker's list.
      await page.bringToFront()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      const saved = await project(page, 'Payments')
      const toggle = { name: 'books, MCP server: in this project' }
      await expect(saved.getByRole('combobox', toggle)).toContainText('On here')
      const edit = await connection(saved, 'Edit books', width)
      await expect(edit.locator('input[data-field="name"]')).toHaveValue(
        'books',
      )
      await expect(edit.locator('input[data-field="command"]')).toHaveValue(
        'fake-mcp-stdio',
      )
      await expect(edit.locator('[data-field="project"]')).toHaveCount(0)
      const cwd = join(stack.ready.run_root, 'Payments')
      await edit.locator('input[data-field="cwd"]').fill(cwd)
      await pictures(edit, info, 'edit')
      await save(edit)
      // Check the edited process itself, including the restart after approval.
      await expect
        .poll(() => stack.invoke('mcp::books::cwd', {}).catch(() => null))
        .toMatchObject({ content: [{ type: 'text', text: cwd }] })
      const { payments, reports } = await checkScope(stack)
      await page.bringToFront()
      await saved.getByRole('button', { name: 'Cancel', exact: true }).click()
      const second = await project(page, 'Reports')
      await expect(second.getByRole('combobox', toggle)).toContainText(
        'As everywhere (off)',
      )

      const sessionId = stack.ready.session.id
      const projectId = here ? payments.id : reports.id
      await stack.invoke('harness::projects::assign', {
        project: projectId,
        session_ids: [sessionId],
      })
      await expect
        .poll(() => stack.invoke('session::get', { session_id: sessionId }))
        .toMatchObject({ meta: { metadata: { project_id: projectId } } })
      const completed = stack.waitForTurnCompleted()
      await stack.send()
      expect(await completed).toMatchObject({ status: 'completed' })
      const status = await stack.invoke('harness::status', {
        session_id: sessionId,
        verbose: true,
      })
      expect(status).toMatchObject({
        tools_off: { servers: here ? [] : [{ name: 'books', by: 'global' }] },
      })
    } finally {
      await stopWorkers(children)
    }
    expectPassingResult(await stack.finish())
  })
}
