// Does a browser draw a PDF inside a page that has the headers of iii's console?
//
//   npm install playwright && npx playwright install --with-deps chromium firefox webkit
//   xvfb-run -a node pdf-headers.mjs shots      with a window as well (Linux)
//   node pdf-headers.mjs shots                  without one where there is no screen
//
// A made-up PDF of two pages, one pink and one green, is put into the page from
// a blob address: in an <iframe>, an <embed> and an <object>. Whether it is
// drawn is read from the pixels of a screenshot. The same page without the
// headers is the control: a browser that draws nothing there has no viewer in
// this mode, and says nothing about the headers.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { chromium, firefox, webkit } from 'playwright'

const folder = process.argv[2]
if (!folder) {
  console.error('usage: node pdf-headers.mjs FOLDER-FOR-SCREENSHOTS')
  process.exit(2)
}
mkdirSync(folder, { recursive: true })

const WHOLE_MS = 180_000
const LAUNCH_MS = 20_000
const STEP_MS = 8_000
/** How long a viewer may take to draw. */
const DRAW_MS = 3_500

// What iii's `ade` worker sends with its page: `router` in ade/src/server.rs,
// lines 166 to 191 of iii-hq/workers at 45095a78dc. The cache rule is from
// `serve_bytes` in ade/src/assets.rs, line 127.
const CONSOLE_HEADERS = {
  'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-dns-prefetch-control': 'off',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-cache, must-revalidate',
}

// By kind and not by value: a viewer's colour profile shifts a pink of 255, 0,
// 200 to 235, 51, 200.
const PAGES = [
  { name: 'page 1', colour: [255, 0, 200], matches: (red, green, blue) => red > 170 && blue > 120 && red - green > 100 && blue - green > 60 },
  { name: 'page 2', colour: [0, 200, 120], matches: (red, green, blue) => green > 140 && green - red > 60 && green - blue > 30 && blue - red > 10 },
]

function madeUpPdf() {
  const content = PAGES.map(({ name, colour }) => `${colour.map((part) => (part / 255).toFixed(3)).join(' ')} rg 0 0 300 180 re f 0 g BT /F1 24 Tf 24 80 Td (Made up, ${name}) Tj ET`)
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...content.flatMap((stream, at) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 180] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * at} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ]),
  ]
  let file = '%PDF-1.4\n'
  const places = objects.map((object, at) => {
    const place = file.length
    file += `${at + 1} 0 obj\n${object}\nendobj\n`
    return place
  })
  const table = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((place) => `${String(place).padStart(10, '0')} 00000 n \n`).join('')}`
  return Buffer.from(`${file}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`, 'latin1')
}

/** The pixels of a PNG as browsers and screen grabbers write it: 8 bits, not
    interlaced, with or without transparency. */
function pixelsOf(png) {
  let at = 8
  let width = 0
  let height = 0
  let channels = 0
  const packed = []
  while (at + 12 <= png.length) {
    const size = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    const body = png.subarray(at + 8, at + 8 + size)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      channels = { 2: 3, 6: 4 }[body[9]] ?? 0
      if (body[8] !== 8 || channels === 0 || body[12] !== 0) throw new Error(`a PNG of another kind: ${body[8]} bits, colour type ${body[9]}`)
    } else if (type === 'IDAT') packed.push(body)
    at += 12 + size
  }
  const raw = inflateSync(Buffer.concat(packed))
  const line = width * channels
  const out = Buffer.alloc(line * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (line + 1)]
    for (let x = 0; x < line; x++) {
      const left = x >= channels ? out[y * line + x - channels] : 0
      const up = y > 0 ? out[(y - 1) * line + x] : 0
      const corner = y > 0 && x >= channels ? out[(y - 1) * line + x - channels] : 0
      const guess = left + up - corner
      const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)]
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner
      out[y * line + x] = raw[y * (line + 1) + 1 + x] + [0, left, up, (left + up) >> 1, paeth][filter]
    }
  }
  return { out, channels, count: width * height }
}

/** How much of a picture has the colour of each page, in percent. */
function coloursIn(png) {
  const { out, channels, count } = pixelsOf(png)
  const found = PAGES.map(() => 0)
  for (let at = 0; at < out.length; at += channels) {
    PAGES.forEach(({ matches }, page) => {
      if (matches(out[at], out[at + 1], out[at + 2])) found[page]++
    })
  }
  return found.map((pixels) => (100 * pixels) / count)
}

const isDrawn = (colours) => colours[0] >= 1

function within(ms, what, promise) {
  let timer
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`${what}: no answer in ${ms / 1000} s`)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>PDF try</title>
<body style="margin:0;background:#fff"><script>
window.refused = []
document.addEventListener('securitypolicyviolation', (event) => refused.push(event.violatedDirective))
</script></body></html>`

const server = http.createServer((request, response) => {
  if (request.url !== '/console' && request.url !== '/control') {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(request.url === '/console' ? CONSOLE_HEADERS : {}) })
  response.end(PAGE)
})

const pdf = madeUpPdf().toString('base64')
const results = []
let finished = false

/** A picture of the whole screen: a viewer can draw in a process of its own that
    the browser's own screenshot leaves out. */
function screen(file) {
  if (process.platform !== 'linux' || !process.env.DISPLAY) return null
  const size = spawnSync('xdpyinfo', { encoding: 'utf8', timeout: 3000 }).stdout?.match(/dimensions:\s+(\d+x\d+)/)?.[1] ?? '1280x1024'
  for (const [tool, ...options] of [
    ['import', '-window', 'root', '-depth', '8', '-define', 'png:color-type=2', file],
    ['ffmpeg', '-v', 'error', '-y', '-f', 'x11grab', '-video_size', size, '-i', process.env.DISPLAY, '-frames:v', '1', '-pix_fmt', 'rgb24', file],
  ]) {
    rmSync(file, { force: true })
    if (spawnSync(tool, options, { timeout: 2500 }).status === 0) return coloursIn(readFileSync(file))
  }
  return null
}

async function tryOne({ browser, name, mode, address, way }) {
  const label = `${name}-${mode}-${way}-${address}`
  const result = { browser: name, mode, way, headers: address === 'console', drawn: null, seen: '', colours: [0, 0], refused: [], notes: [] }
  results.push(result)
  let context
  try {
    context = await within(STEP_MS, 'a new page', browser.newContext({ viewport: { width: 900, height: 700 } }))
    const page = await within(STEP_MS, 'a new page', context.newPage())
    page.on('download', () => result.notes.push('offered as a download'))
    const answer = await within(STEP_MS, 'opening the page', page.goto(`http://127.0.0.1:${server.address().port}/${address}`))
    const policy = answer.headers()['content-security-policy']
    if ((policy === CONSOLE_HEADERS['content-security-policy']) !== result.headers) throw new Error(`the page came with the wrong headers: ${policy}`)
    // As the IDE does it: the bytes are in the page, and get an address there.
    await within(
      STEP_MS,
      'putting the PDF into the page',
      page.evaluate(
        ([way, base64]) => {
          const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
          const element = document.createElement(way)
          element.style.cssText = 'display:block;width:900px;height:700px;border:0'
          if (way !== 'iframe') element.type = 'application/pdf'
          element[way === 'object' ? 'data' : 'src'] = url
          document.body.append(element)
        },
        [way, pdf],
      ),
    )
    const file = join(folder, `${label}.png`)
    const until = Date.now() + DRAW_MS
    do {
      await new Promise((done) => setTimeout(done, 400))
      result.colours = coloursIn(await within(STEP_MS, 'a screenshot', page.screenshot({ path: file })))
    } while (!isDrawn(result.colours) && Date.now() < until)
    result.drawn = isDrawn(result.colours)
    if (result.drawn) result.seen = 'screenshot'
    else if (mode === 'window') {
      await within(STEP_MS, 'coming to the front', page.bringToFront())
      const colours = screen(join(folder, `${label}-screen.png`))
      if (colours === null) result.notes.push('the screen itself could not be looked at')
      else if (isDrawn(colours)) Object.assign(result, { drawn: true, seen: 'screen', colours })
    }
    const said = await within(STEP_MS, 'asking the page', page.evaluate(() => ({ refused: window.refused, viewer: navigator.pdfViewerEnabled })))
    result.refused = said.refused
    result.notes.push(`pdfViewerEnabled: ${said.viewer}`)
  } catch (error) {
    result.notes.push(String(error.message).split('\n')[0])
  }
  if (context) await within(STEP_MS, 'closing the page', context.close()).catch((error) => result.notes.push(error.message))
  const word = result.drawn === null ? 'NOT KNOWN' : result.drawn ? `DRAWN (${result.seen})` : 'not drawn'
  const shares = result.colours.map((share, page) => `${PAGES[page].name} ${share.toFixed(1)} %`).join(', ')
  console.log(
    [name.padEnd(9), mode.padEnd(9), way.padEnd(7), (result.headers ? "console's headers" : 'no headers').padEnd(18), word.padEnd(19), shares, result.refused.length ? `refused by ${result.refused.join(', ')}` : '', result.notes.join('; ')].join(' ').trimEnd(),
  )
}

/** Counting has to work before it can say that something is missing. */
async function canCount(browser) {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } })
  await page.setContent(`<body style="margin:0">${PAGES.map(({ colour }) => `<div style="height:200px;background:rgb(${colour.join()})"></div>`).join('')}`)
  const shares = coloursIn(await page.screenshot())
  await page.close()
  if (shares.some((share) => Math.abs(share - 28.6) > 3)) throw new Error(`the colours of a plain page are not found: ${shares.map((share) => share.toFixed(1)).join(', ')} %`)
}

async function tryBrowser(name, type, mode, options) {
  let browser
  try {
    browser = await within(LAUNCH_MS, `starting ${name}`, type.launch({ headless: mode === 'headless', timeout: LAUNCH_MS, ...options }))
    console.log(`${name} ${browser.version()}, ${mode}`)
  } catch (error) {
    console.log(`${name} ${mode} DID NOT START: ${String(error.message).split('\n')[0]}`)
    return
  }
  try {
    await within(STEP_MS, 'counting', canCount(browser))
    for (const address of ['control', 'console']) for (const way of ['iframe', 'embed', 'object']) await tryOne({ browser, name, mode, address, way })
  } catch (error) {
    console.log(`${name} ${mode} NOT TRIED: ${String(error.message).split('\n')[0]}`)
  }
  await within(STEP_MS, `closing ${name}`, browser.close()).catch((error) => console.log(error.message))
}

function finish(code, why) {
  if (finished) return
  finished = true
  console.log(`\n${why}\n`)
  const runs = [...new Set(results.map(({ browser, mode }) => `${browser} ${mode}`))]
  for (const run of runs) {
    for (const way of ['iframe', 'embed', 'object']) {
      const of = (headers) => results.find((result) => `${result.browser} ${result.mode}` === run && result.way === way && result.headers === headers)?.drawn ?? null
      const [control, own] = [of(false), of(true)]
      const verdict =
        control === null || own === null ? 'not known' : own ? 'WORKS with the console’s headers' : control ? 'BLOCKED by the console’s headers' : 'says nothing: not drawn without the headers either'
      console.log(`${run.padEnd(19)}${way.padEnd(8)}${verdict}`)
    }
  }
  writeFileSync(join(folder, 'results.json'), `${JSON.stringify(results, null, 2)}\n`)
  process.exit(code)
}

setTimeout(() => finish(1, `STOPPED after ${WHOLE_MS / 1000} s, the rest is missing`), WHOLE_MS)

const browsers = [
  // The full browser: the small one that Playwright takes by itself for this
  // mode has no PDF viewer.
  ['chromium', chromium, { headless: { channel: 'chromium' }, window: {} }],
  // Playwright's Firefox can come with its viewer switched off.
  ['firefox', firefox, { headless: { firefoxUserPrefs: { 'pdfjs.disabled': false } }, window: { firefoxUserPrefs: { 'pdfjs.disabled': false } } }],
  ['webkit', webkit, { headless: {}, window: {} }],
]

await within(STEP_MS, 'the server', new Promise((done) => server.listen(0, '127.0.0.1', done)))
await Promise.all(browsers.map(([name, type, options]) => tryBrowser(name, type, 'headless', options.headless)))
if (process.platform !== 'linux' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
  // One after the other: they share the screen.
  for (const [name, type, options] of browsers) await tryBrowser(name, type, 'window', options.window)
} else console.log('no screen here: start it with `xvfb-run -a` to try with a window too')
finish(0, 'done')
