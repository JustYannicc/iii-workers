import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { openSession, test } from './harness-stack'

test.use({ scenario: 'streamed-text', viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })
test.setTimeout(720_000)
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

const SHOP = `const http = require('node:http')
const [port, title] = [Number(process.argv[2]), process.argv[3]]
const page = \`<!doctype html><title>\${title}</title><style>
:root{color-scheme:light dark}body{margin:0;font:18px system-ui;background:#fff;color:#1c1917}
main{max-width:640px;margin:0 auto;padding:48px 24px}h1{font-size:40px}li{padding:12px 0;border-bottom:1px solid #d6d3d1;list-style:none}ul{padding:0}
@media (prefers-color-scheme:dark){body{background:#0c0a09;color:#fafaf9}li{border-color:#44403c}}</style>
<main><h1>\${title}</h1><ul><li>Pears, 1 kg</li><li>Rye bread</li><li>Mountain cheese</li></ul></main>\`
http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(page) }).listen(port, '127.0.0.1')`

test('links, dev servers, light and dark', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const dir = mkdtempSync('/tmp/n49-')
  const log = (name: string) => openSync(path.join(PICS, `${name}.log`), 'a')
  const say = (...w: unknown[]) => console.log('TRY', ...w.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))
  const shop = path.join(dir, 'shop')
  mkdirSync(shop)
  writeFileSync(path.join(shop, 'serve.js'), SHOP)
  writeFileSync(path.join(dir, 'browser.yaml'), 'browser:\n  headless: true\n')
  const engine = stack.ready.engine_url
  const env = { ...process.env, III_COMPOSE_DIR: dir }
  const children: ChildProcess[] = []
  // Started after the chat's message: the browser worker adds to the system
  // prompt, and the scripted model takes only the one it knows.
  const startWorkers = () => children.push(
    spawn(path.join(BIN, 'browser'), ['--config', path.join(dir, 'browser.yaml'), '--url', engine], { cwd: dir, env, stdio: ['ignore', log('browser'), log('browser')] }),
    spawn(path.join(BIN, 'ide'), ['--config', path.join(process.env.TRY_REPO as string, 'ide/config.yaml'), '--url', engine], { cwd: dir, env, stdio: ['ignore', log('ide'), log('ide')] }),
  )
  const serve = (port: number, title: string) => {
    const child = spawn('node', ['serve.js', String(port), title], { cwd: shop, stdio: 'ignore' })
    children.push(child)
    return child
  }
  const failed: string[] = []
  type Answer = Record<string, any>
  const call = async (id: string, payload: Record<string, unknown>): Promise<Answer> => {
    try {
      return (await stack.invoke(id, payload)) as Answer
    } catch (e) {
      return { error: String((e as Error).message ?? JSON.stringify(e)) }
    }
  }
  const until = async <T>(what: string, read: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> => {
    const end = Date.now() + ms
    let last: unknown
    while (Date.now() < end) {
      const got = await read()
      if (got) return got as T
      last = got
      await page.waitForTimeout(500)
    }
    throw new Error(`never: ${what} (${JSON.stringify(last)})`)
  }
  // Each stands on its own, so that one run shows everything that is wrong.
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
      await page.screenshot({ path: `${PICS}/${name}.png` })
    } catch (e) {
      failed.push(name)
      say('FAILED', name, String((e as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/failed-${name}.png` }).catch(() => undefined)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  const tabs = async () => ((await call('browser::sessions::list', {})).sessions ?? []) as Answer[]
  const at = async (port: number) => (await tabs()).find((t) => String(t.url).includes(`:${port}/`))
  const dark = async (id: string) =>
    (await call('browser::evaluate', { session_id: id, expression: "matchMedia('(prefers-color-scheme: dark)').matches" })).value
  const appearance = async (label: string) => {
    await page.getByRole('button', { name: 'browser menu' }).first().click()
    await page.getByRole('menuitem', { name: 'Appearance' }).hover()
    await page.getByRole('menuitemradio', { name: label }).waitFor()
  }
  try {
    await openSession(page, stack)
    const completed = stack.waitForTurnCompleted()
    await stack.send()
    say('turn', (await completed).status)
    startWorkers()
    const first = serve(5173, 'Corner shop')
    await until('the browser answers', async () => Array.isArray((await call('browser::sessions::list', {})).sessions), 90_000)
    const listed = async () => ((await call('shell::servers::list', { all: true })).servers ?? []) as Answer[]
    await until('ide lists the server', async () => (await listed()).some((s) => s.port === 5173), 60_000)
    say('servers', await listed())
    await page.waitForTimeout(4_000)
    const link = page.locator('a[href^="http://localhost:5173"]').last()

    await step('1-link-in-the-chat', async () => {
      await link.waitFor()
      await link.hover()
    })
    await step('2-right-mouse-button', async () => {
      await link.click({ button: 'right' })
      await page.getByRole('menuitem', { name: "Open in iii's browser" }).waitFor()
    })
    await page.keyboard.press('Escape')
    await step('3-link-opens-beside-the-chat', async () => {
      await link.click()
      await until('a tab on 5173 with the shop', async () => (await at(5173))?.title === 'Corner shop')
      await page.waitForTimeout(3_000)
      const said = `${await page.locator('.br-ui-url-host').allInnerTexts()} ${await page.locator('[data-iii-ui="browser"] form input').first().inputValue()}`
      say('address bar', said)
      if (!said.includes('localhost:5173')) throw new Error(`the address bar says "${said}"`)
    })
    await step('4-again-the-same-tab', async () => {
      await link.click()
      await page.waitForTimeout(2_000)
      const n = (await tabs()).filter((t) => String(t.url).includes(':5173/')).length
      if (n !== 1) throw new Error(`${n} tabs on 5173`)
    })
    const shopTab = String((await at(5173))?.session_id)
    await step('5-appearance-menu', async () => {
      await appearance('Dark')
    })
    await step('6-dark', async () => {
      await page.getByRole('menuitemradio', { name: 'Dark' }).click()
      await until('the page is told dark', async () => (await dark(shopTab)) === true)
      await page.waitForTimeout(2_000)
    })
    await step('7-light', async () => {
      await appearance('Light')
      await page.getByRole('menuitemradio', { name: 'Light' }).click()
      await until('the page is told light', async () => (await dark(shopTab)) === false)
      await page.waitForTimeout(2_000)
    })
    serve(5180, 'Stock list')
    await step('8-new-tab-lists-servers', async () => {
      await page.getByRole('button', { name: 'new tab', exact: true }).first().click()
      await page.getByText('localhost:5180').first().waitFor({ timeout: 25_000 })
      for (const port of [22, 53])
        if (await page.getByText(`localhost:${port}`, { exact: true }).count()) throw new Error(`port ${port} is offered`)
    })
    await step('9-server-opened-from-the-list', async () => {
      await page.getByText('localhost:5180').first().click()
      await until('a tab on 5180', async () => (await at(5180))?.title === 'Stock list')
      await page.waitForTimeout(2_000)
    })
    await step('a-waits-for-a-server', async () => {
      const started = await call('browser::sessions::start', { url: 'http://localhost:5190/', conversation_id: stack.ready.session.id })
      say('5190', started.error)
      await page.locator('[aria-label="browser tabs"]').getByText('localhost', { exact: true }).last().click()
      await page.getByText('Nothing answers on localhost:5190 yet').first().waitFor()
    })
    await step('b-opens-once-it-is-up', async () => {
      serve(5190, 'Price tags')
      await until('the tab opened by itself', async () => (await at(5190))?.title === 'Price tags')
      await page.waitForTimeout(2_000)
    })
    await step('c-server-is-gone', async () => {
      await link.click()
      await page.waitForTimeout(1_500)
      first.kill()
      await page.getByText('The server on localhost:5173 is gone').first().waitFor({ timeout: 25_000 })
    })
  } finally {
    for (const child of children) child.kill()
  }
  if (failed.length) throw new Error(`failed: ${failed.join(', ')}`)
})
