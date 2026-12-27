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

test('the sites of a cookie file', async ({ page, stack }) => {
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
    await link.click()
    await until('the shop', async () => (await at(5173))?.title === 'Corner shop')
    const id = String((await at(5173))?.session_id)
    const later = Math.floor(Date.now() / 1000) + 86_400
    const line = (...f: (string | number)[]) => f.join('\t')
    const file = [
      '# Netscape HTTP Cookie File',
      line('.pears.example', 'TRUE', '/', 'TRUE', later, 'sid', 'made-up-1'),
      line('accounts.pears.example', 'FALSE', '/', 'TRUE', later, '__Host-login', 'made-up-2'),
      line('mail.pears.example', 'FALSE', '/', 'TRUE', later, 'box', 'made-up-3'),
      line('bakery.example', 'FALSE', '/', 'TRUE', later, 'basket', 'made-up-4'),
      line('.news.example', 'TRUE', '/', 'TRUE', later, 'reader', 'made-up-5'),
      line('.news.example', 'TRUE', '/', 'TRUE', 1_600_000_000, 'old', 'made-up-6'),
    ].join('\n')
    const sites = ['https://pears.example/', 'https://accounts.pears.example/', 'https://mail.pears.example/', 'https://bakery.example/', 'https://news.example/']
    const names = async (urls: string[]) => (((await call('browser::cookies::list', { session_id: id, urls })).cookies ?? []) as Answer[]).map((c) => c.name).sort()
    await step('1-the-sites-of-the-file', async () => {
      await page.getByRole('button', { name: 'browser menu' }).first().click()
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('menuitem', { name: 'Import cookies' }).click()
      await (await chooser).setFiles({ name: 'cookies.txt', mimeType: 'text/plain', buffer: Buffer.from(file) })
      await page.getByText('Load sign-ins from this file').waitFor()
      if (await page.locator('.br-ui-cookie-file input[type=checkbox]:checked').count()) throw new Error('something is picked')
      const text = await page.locator('.br-ui-cookie-file').innerText()
      say('dialog', text)
      if (/sid|__Host|made-up/.test(text)) throw new Error('a name or a value shows')
      if ((await names(sites)).length) throw new Error('cookies before anything was loaded')
    })
    await step('2-one-site-picked', async () => {
      await page.locator('.br-ui-cookie-file-sites li').filter({ hasText: 'accounts.pears.example' }).getByRole('checkbox').click()
      await page.getByRole('button', { name: 'Load 1 site' }).waitFor()
    })
    await step('3-loaded', async () => {
      await page.getByRole('button', { name: 'Load 1 site' }).click()
      await page.getByText('Loaded 3 cookies').waitFor()
      say('all', await names(sites))
      if ((await names(sites)).join() !== '__Host-login,box,sid') throw new Error('other cookies than picked')
      if ((await names(['https://mail.pears.example/'])).join() !== 'box,sid') throw new Error('a cookie went further than its file says')
    })
  } finally {
    for (const child of children) child.kill()
  }
  if (failed.length) throw new Error(`failed: ${failed.join(', ')}`)
})
