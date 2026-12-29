// chrome.mjs BUNDLE FOLDER: the page's own toWav in the real Chrome, over recordings as phones and apps make them.
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const { chromium } = createRequire(process.cwd() + '/ade/web/package.json')('@playwright/test')
const [bundle, folder] = process.argv.slice(2)
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
page.on('pageerror', (e) => console.log('page error', e.message))
await page.addScriptTag({ content: readFileSync(bundle, 'utf8') })
let wrong = 0
for (const name of readdirSync(folder).sort()) {
  const base64 = readFileSync(join(folder, name)).toString('base64')
  const got = await page.evaluate(async ({ name, base64 }) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    try {
      const started = performance.now()
      const wav = await window.sound.toWav(new File([bytes], name), 10 * 1024 * 1024)
      const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
      const s = new Int16Array(wav.slice(44).buffer)
      let sum = 0
      for (const v of s) sum += (v / 32768) ** 2
      return { rate: view.getUint32(24, true), channels: view.getUint16(22, true), secs: s.length / view.getUint32(24, true) / view.getUint16(22, true), loud: Math.sqrt(sum / s.length), ms: Math.round(performance.now() - started) }
    } catch (e) { return { error: e.message } }
  }, { name, base64 })
  const good = name.startsWith('no-') ? /can't read the sound|no sound it can read/.test(got.error ?? '')
    : name.startsWith('long-') ? /up to 5\.\d go from the browser|longer than the 5 minutes/.test(got.error ?? '')
    : !got.error && got.loud > 0.01 && Math.abs(got.secs - Number(process.env.SECS)) < 0.2 && (name.endsWith('.wav') || (got.rate === 16000 && got.channels === 1))
  if (!good) wrong++
  console.log(good ? 'ok   ' : 'WRONG', name, JSON.stringify(got))
}
await browser.close()
process.exit(wrong ? 1 : 0)
