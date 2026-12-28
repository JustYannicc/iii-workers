import { execSync } from 'node:child_process'
import { createServer } from 'node:http'
import { type Page, test } from '@playwright/test'
// Where is the page when Tab gets stuck? It reports the start and end of each step of its own (past the test browser's channel),
// and gdb says what the web process does then. The plain page has the same number of buttons and none of iii's code.
const soon = <T,>(p: Promise<T>, ms = 5000) => Promise.race([p.then((v) => v as T | 'HUNG', () => 'HUNG' as const), new Promise<'HUNG'>((r) => setTimeout(() => r('HUNG'), ms))])
const sh = (c: string) => { try { return execSync(c, { encoding: 'utf8', timeout: 60_000, maxBuffer: 1e8 }) } catch (e) { return `failed: ${String((e as { stdout?: string }).stdout ?? e).slice(0, 4000)}` } }
const cpu = () => Object.fromEntries(sh("for p in $(pgrep -f 'W(PE|ebKit)WebProcess|W(PE|ebKit)NetworkProcess|MiniBrowser'); do echo $p $(tr '\\0' ' ' < /proc/$p/cmdline | cut -c1-60 | tr ' ' '_') $(awk '{print $3, $14+$15}' /proc/$p/stat) $(cat /proc/$p/wchan 2>/dev/null); done").trim().split('\n').map((l) => [l.split(' ')[0], l]))
let shown = 0
async function walk(page: Page, name: string, url: string, first: string) {
  const got = new Map<number, string>()
  const server = createServer((req, res) => { const [n, what] = decodeURIComponent((req.url ?? '').slice(1)).split('|'); got.set(Number(n), what); res.setHeader('access-control-allow-origin', '*'); res.end() })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  await page.addInitScript((to) => {
    let n = 0
    const send = window.fetch.bind(window)
    const say = (what: string) => { void send(`http://127.0.0.1:${to}/${encodeURIComponent(`${++n}|${what}`)}`, { mode: 'no-cors' }).catch(() => {}) }
    const around = (what: string, f: (...a: never[]) => unknown) => function (this: unknown, ...a: never[]) { say(`> ${what}`); try { return f.apply(this, a) } finally { say(`< ${what}`) } }
    setInterval(() => say('timer'), 1000)
    const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => raf(around('frame', f as never) as FrameRequestCallback)
    for (const k of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver'] as const) { const Own = window[k] as never as new (f: never, o?: never) => object; (window as never as Record<string, unknown>)[k] = class extends Own { constructor(f: never, o?: never) { super(around(k, f) as never, o) } } }
    const add = EventTarget.prototype.addEventListener; const wrapped = new WeakMap<object, never>()
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, f: never, o?: never) {
      if (typeof f !== 'function' || !/^(key|focus|blur|scroll|select)/.test(type)) return add.call(this, type, f, o)
      const w = wrapped.get(f) ?? (around(`on ${type}`, f) as never); wrapped.set(f, w); return add.call(this, type, w, o)
    }
    const off = EventTarget.prototype.removeEventListener
    EventTarget.prototype.removeEventListener = function (this: EventTarget, type: string, f: never, o?: never) { off.call(this, type, f, o); const w = f && typeof f === 'function' ? wrapped.get(f) : undefined; if (w) off.call(this, type, w, o) }
    const own = Element.prototype as never as Record<string, (...a: never[]) => unknown>; for (const k of ['scrollTo', 'scrollIntoView', 'scrollBy']) own[k] = around(k, own[k])
    HTMLElement.prototype.focus = around('focus()', HTMLElement.prototype.focus as never) as never
    const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!; Object.defineProperty(Element.prototype, 'scrollTop', { ...top, set: around('scrollTop=', top.set as never) as never })
    add.call(window, 'keydown', () => say('KEY'), true); add.call(window, 'focusin', ((e: Event) => say(`FOCUS ${(e.target as Element).getAttribute?.('aria-label')?.slice(0, 30)}`)) as never, true)
  }, (server.address() as { port: number }).port)
  await page.goto(url); await page.locator(first).first().focus()
  let stuck = false
  for (let step = 0; step < 90 && !stuck; step++) {
    if ((await soon(page.keyboard.press('Tab').then(() => 1))) !== 'HUNG') continue
    stuck = true
    const a = cpu(); await new Promise((r) => setTimeout(r, 2000)); const b = cpu()
    const ids = [...got.keys()].sort((x, y) => x - y)
    console.log(`HUNG ${name} step ${step}; the last 14 of ${ids.length}: ${ids.slice(-14).map((i) => got.get(i)).join(' ; ')}`)
    for (const p in b) console.log(`HUNG process ${b[p]} (was ${a[p]?.split(' ').slice(2).join(' ') ?? 'new'}; 200 = one full core)`)
    if (shown++ < 4)
      for (const p in b) if (/WebProcess/.test(b[p])) for (let s = 0; s < 2; s++) console.log(`HUNG stack ${p} sample ${s}\n${sh(`timeout 50 gdb -p ${p} -batch -ex "set pagination off" -ex "thread 1" -ex "bt 45" ${s ? '' : '-ex "thread apply all bt 6"'} 2>&1 | grep -E "^#|^Thread" | cut -c1-210 | head -${s ? 45 : 110} | sed 's/^/STACK /'`)}`)
    console.log(`HUNG later: ${await soon(page.evaluate(() => 'answers again'), 15000)}, ${got.size - ids.length} new reports`)
  }
  if (!stuck) console.log(`fine ${name}`)
  server.close(); server.closeAllConnections()
}
const plain = `data:text/html,${encodeURIComponent(`<div style="height:700px;overflow:auto">${Array.from({ length: 60 }, (_, i) => `<div tabindex=0 aria-label="row ${i}" style="height:65px">row ${i}<button aria-label="a ${i}">a</button><button aria-label="b ${i}">b</button></div>`).join('')}</div>`)}`
for (let round = 0; round < 60; round++) {
  test(`iii ${round}`, ({ page }) => walk(page, 'iii', '/transcript-stress.html?sidebar=300', '[aria-label="open Chat 0 about something long enough to fade"]'))
  test(`plain ${round}`, ({ page }) => walk(page, 'plain', plain, '[aria-label="row 0"]'))
}
