// Two short sounds in a real Chromium, and the controls the browser was given for them.
import { rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const root = process.env.ROOT
const req = createRequire(`${root}/ade/web/package.json`)
const load = async (name) => import(pathToFileURL(req.resolve(name)).href)
const { build } = await load('vite')
const pw = await load('@playwright/test')
const { chromium } = pw.default ?? pw
const entry = `${root}/voice/ui/src/zz-lock.ts`
writeFileSync(entry, `
import { BrowserPlayback } from './lib/playback'
import { showOnLockScreen } from './lib/lock-screen'
const wav = (seconds) => { const rate = 8000, n = rate * seconds, b = new DataView(new ArrayBuffer(44 + n)); const w = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF'); b.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true); b.setUint32(28, rate, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); w(36, 'data'); b.setUint32(40, n, true)
  for (let i = 0; i < n; i++) b.setUint8(44 + i, 128 + 40 * Math.sin(i / 3)); let s = ''; new Uint8Array(b.buffer).forEach((c) => { s += String.fromCharCode(c) }); return btoa(s) }
const real = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession)
const w = window as any
w.handlers = {}; navigator.mediaSession.setActionHandler = (a, h) => { real(a, h); w.handlers[a] = h }
const p = new BrowserPlayback(); w.p = p; w.seen = []; let made = 0
showOnLockScreen(p, p.stop)
p.subscribe(() => w.seen.push(p.getState().phase + '/' + navigator.mediaSession.playbackState + '/' + (navigator.mediaSession.metadata?.title ?? '-')))
document.body.onclick = () => { for (const s of [6, 2]) p.enqueue(async () => { made++; return { mime: 'audio/wav', audio_base64: wav(s) } as any }) }
`)
let js
try {
  const result = await build({ configFile: false, root: `${root}/voice/ui`, logLevel: 'error', build: { write: false, minify: false, rollupOptions: { input: entry } } })
  js = result.output.find((f) => f.type === 'chunk' && f.isEntry).code
} finally { rmSync(entry) }
let bad = 0
const check = (name, ok, got) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(got)})`}`) }
const browser = await chromium.launch()
const page = await browser.newPage()
page.on('pageerror', (e) => check(`no page error: ${e.message}`, false))
await page.route('**/*', (r) => { const p = new URL(r.request().url()).pathname; return p === '/' ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>play<script type="module" src="/x.js"></script>' }) : p === '/x.js' ? r.fulfill({ contentType: 'text/javascript', body: js }) : r.fulfill({ status: 404 }) })
await page.goto('https://ade.test/')
const now = () => page.evaluate(() => ({ phase: p.getState().phase, state: navigator.mediaSession.playbackState, title: navigator.mediaSession.metadata?.title ?? null, at: p.playing()?.seconds ?? null, handlers: Object.entries(handlers).filter(([, h]) => h).map(([a]) => a).sort() }))
let s = await now(); check('nothing before it reads', s.title === null && s.handlers.length === 0, s)
await page.click('body'); await page.waitForTimeout(1500)
s = await now(); check('while it reads: title, and all three controls', s.phase === 'speaking' && s.state === 'playing' && s.title === 'Reading aloud' && s.handlers.join() === 'pause,play,stop', s)
await page.evaluate(() => handlers.pause()); await page.waitForTimeout(300)
const a = await now(); await page.waitForTimeout(700); const b = await now()
check('pause stops the sound', a.phase === 'paused' && a.state === 'paused' && a.at === b.at && a.handlers.join() === 'play,stop', [a, b])
await page.evaluate(() => handlers.play()); await page.waitForTimeout(600)
s = await now(); check('go on', s.phase === 'speaking' && s.at > b.at, s)
await page.waitForTimeout(5000)
s = await now(); check('the second sound follows', s.phase === 'speaking' && s.at < 2, s)
const seen = await page.evaluate(() => seen); check('the controls stay between the two', !seen.some((x) => !x.startsWith('idle') && x.endsWith('/-')), seen)
await page.waitForTimeout(2500)
s = await now(); check('all gone at the end', s.phase === 'idle' && s.state === 'none' && s.title === null && s.handlers.length === 0, s)
await page.click('body'); await page.waitForTimeout(800); await page.evaluate(() => handlers.stop()); await page.waitForTimeout(200)
s = await now(); check('stop ends it', s.phase === 'idle' && s.title === null, s)
await browser.close(); console.log(bad ? `${bad} FAILED` : 'all ok'); process.exit(bad ? 1 : 0)
