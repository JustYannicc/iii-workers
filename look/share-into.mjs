// usage: WEB=<checkout>/ade/web node share-into.mjs   The real service worker and a real form post, on a page of our own.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const web = process.env.WEB ?? `${import.meta.dirname}/../share-into/ade/web`
const req = createRequire(`${web}/package.json`)
const load = async (name) => import(pathToFileURL(req.resolve(name)).href)
const { build } = await load('vite')
const pw = await load('@playwright/test')
const { chromium, devices } = pw.default ?? pw
const entry = `${web}/e2e/zz-share.ts`
writeFileSync(entry, "import { takeSharedIn } from '../src/lib/shared-in'\nObject.assign(window, { take: async () => (await takeSharedIn()).map((s) => ({ text: s.text, files: s.files.map((f) => [f.name, f.type, f.size]) })) })\n")
let script
try {
  const result = await build({ configFile: false, root: web, publicDir: false, logLevel: 'error', resolve: { alias: { '@': `${web}/src` } }, build: { write: false, minify: false, rollupOptions: { input: entry } } })
  script = result.output.find((f) => f.type === 'chunk' && f.isEntry).code
} finally { rmSync(entry) }
const sw = readFileSync(`${web}/public/sw.js`, 'utf8').replaceAll('__SHELL_VERSION__', 'look')
const posts = []
const server = createServer((request, response) => {
  if (request.method === 'POST') posts.push(request.url)
  const path = request.url.split('?')[0]
  const [type, body] = path === '/console/' ? ['text/html', '<!doctype html><script type="module" src="./assets/look.js"></script>'] : path === '/console/sw.js' ? ['text/javascript', sw] : path === '/console/assets/look.js' ? ['text/javascript', script] : ['text/plain', '']
  response.writeHead(body ? 200 : 404, { 'content-type': type }).end(body)
}).listen(0, '127.0.0.1')
await new Promise((done) => server.once('listening', done))
const home = `http://127.0.0.1:${server.address().port}/console/`
let bad = 0
const check = (name, ok, got) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(got)})`}`) }
const browser = await chromium.launch()
const page = await (await browser.newContext(devices['Pixel 7'])).newPage()
await page.goto(home)
await page.evaluate(async () => { await navigator.serviceWorker.register('./sw.js'); if (!navigator.serviceWorker.controller) await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true })) })
// What the phone does when another app shares: a form post, as a navigation.
await Promise.all([page.waitForNavigation({ timeout: 20000 }), page.evaluate(() => {
  const form = document.createElement('form')
  Object.assign(form, { action: './share', method: 'post', enctype: 'multipart/form-data' })
  for (const [name, value] of [['title', 'A page'], ['text', 'Look at https://a.test/x'], ['url', 'https://a.test/x']]) { const i = document.createElement('input'); i.name = name; i.value = value; form.append(i) }
  const files = document.createElement('input'); files.type = 'file'; files.name = 'files'; files.multiple = true
  const list = new DataTransfer(); list.items.add(new File(['12345'], 'screen.png', { type: 'image/png' })); list.items.add(new File(['a,b'], 'table.csv', { type: 'text/csv' })); files.files = list.files
  form.append(files); document.body.append(form); form.submit()
})])
await page.waitForFunction(() => 'take' in window)
check('the phone ends on the console', page.url() === home, page.url())
check('the share never reaches the server', posts.length === 0, posts)
const taken = await page.evaluate(() => window.take())
const wanted = [{ text: 'Look at https://a.test/x\nA page', files: [['screen.png', 'image/png', 5], ['table.csv', 'text/csv', 3]] }]
check('the words and both files arrive', JSON.stringify(taken) === JSON.stringify(wanted), taken)
const again = await page.evaluate(() => window.take())
check('and only once', again.length === 0, again)
await browser.close(); server.close()
console.log(bad ? `${bad} FAILED` : 'all ok')
process.exit(bad ? 1 : 0)
