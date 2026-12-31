// The voice page's words and mic in iii's released console, with a made-up voice: silent sound, known times.
// Args: page url, engine url, folder for pictures, dist of the words' page, dist of the mic's page
const [url, engine, shots, wordsDist, micDist, recDist, recUrl, playerDist, settingsDist] = process.argv.slice(2)
const { chromium, webkit } = await import(process.env.PLAYWRIGHT); const { registerWorker } = await import(process.env.SDK)
import { readFileSync } from 'node:fs'
const iii = registerWorker(engine, { workerName: 'voice' })
const fn = (id, f) => iii.registerFunction(id, f)
let dist = [wordsDist, playerDist, settingsDist, micDist, recDist, process.env.UNDER, process.env.HERE, process.env.TAPS, process.env.LETTER].find((d) => d && d !== '-'), timed = true, heard = '', n = 0, breaks = '', slow = 0; const said = []; const WORD = 0.4
const wav = (seconds) => { const size = Math.ceil(seconds * 8000), b = Buffer.alloc(44 + size, 128); b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(size, 40); return b.toString('base64') }
// As the worker prepares it: no code, links by their label or host.
const prose = (t) => t.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/([^/\s]+)\S*/g, '$1').replace(/^#+ |^[-*] |\*\*/gm, '').replace(/\s+/g, ' ').trim()
const ALL_ON = { dictation: true, read_aloud: true, voice_chat: true }; let parts = ALL_ON
fn('voice::doctor', async () => ({ parts, setup_completed: true, stt: { backend: 'local', model: 'made-up', installed: true, loaded: true, live_model: 'made-up', live_installed: true, live_loaded: true, models_dir: '/tmp', final_model: 'made-up', final_state: 'loaded' }, tts: { backend: 'router', available: true, playing: 0 }, chat_controls: true, sessions: 0, version: '9.9.9' }))
const prepared = []; const spoken = []
fn('voice::speech::prepare', async ({ text, complete, ...parts }) => (prepared.push(parts), { text: complete ? prose(text) : prose(text.slice(0, Math.max(text.lastIndexOf('. '), 0))) + ' ', max_chunk_chars: 600 }))
fn('voice::speak', async ({ text, words, voice, language, speed }) => { said.push(text); spoken.push({ voice, language, speed }); const all = text.split(/\s+/); await new Promise((r) => setTimeout(r, 150)); return { backend: 'router', speech_id: `s${++n}`, played: false, mime: 'audio/wav', audio_base64: wav(all.length * WORD), duration_secs: all.length * WORD, ...(timed && words ? { words: all.map((w, i) => ({ text: w, start: i * WORD, end: (i + 1) * WORD })) } : {}) } })
const VOICES = [['mira', 'Mira'], ['otto', 'Otto'], ['lena', 'Lena']].map(([id, name]) => ({ id, name, languages: ['en', 'de'] }))
fn('voice::choices::list', async () => ({ listening: { chosen: null, ready: false, options: [] }, reading: { chosen: 'service:demo', ready: true, options: [{ id: 'service:demo', kind: 'service', name: 'Demo Voices', about: 'Made up.', ready: true, needs: [], model: 'clear-2', models: [{ id: 'clear-2', name: 'Clear 2' }], voice: { id: 'mira', name: 'Mira' }, voices: 'list' }] }, memory: { unload_after_minutes: 5, loaded: [] } }))
fn('voice::voices::list', async () => ({ voices: VOICES })); fn('voice::dictation::list', async () => ({ sessions: [] })); fn('voice::models::list', async () => ({ active: '', models_dir: '/tmp', models: [] }))
fn('voice::dictation::start', async () => ({ session_id: `d${++n}`, model: 'made-up', sample_rate: 16000 }))
fn('voice::dictation::push', async ({ seq }) => { if (breaks === 'push' && seq === 2) { breaks = ''; throw new Error('connection lost') } return { accepted: true, seq, queued_ms: 0 } })
fn('voice::dictation::stop', async ({ session_id, discard }) => (await new Promise((r) => setTimeout(r, slow)), { ...(breaks === 'service' && !discard ? { error: 'The service is down.' } : {}), session_id, text: discard ? '' : heard, segments: [], duration_secs: 1 }))
fn('voice::ui-content', async ({ path }) => ({ content: readFileSync(`${dist}/${path.split('/')[1]}`, 'utf8'), content_type: path.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8' }))
const observe = () => { for (const [kind, path] of [['style', 'voice/styles.css'], ['script', 'voice/page.js']]) iii.observe({ function_id: 'ade::ui::asset', args: { kind, path } }, 'voice::ui-content') }
observe(); await new Promise((r) => setTimeout(r, 1500))

const inWebKit = Boolean(process.env.TAPS)
const browser = inWebKit ? await webkit.launch() : await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
let bad = 0; const need = (ok, why) => { if (!ok) throw new Error(why) }
const open = async (scheme, phone, page = url) => {
  const ctx = await browser.newContext({ colorScheme: scheme, permissions: inWebKit ? [] : ['microphone'], ...(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } }) })
  // A console from source brings a developer's toolbar, which lies over Send on a phone.
  await ctx.route(/deps\/agentation\.js/, (route) => route.fulfill({ contentType: 'text/javascript', body: 'export const Agentation = () => null' }))
  if (process.env.WHO) await ctx.addInitScript(() => {
    Error.stackTraceLimit = 100; const last = []
    const name = (t) => t instanceof Element ? `${t.tagName}.${t.className?.baseVal ?? t.className}[${t.getAttribute('aria-label') ?? ''}]`.slice(0, 90) : String(t)
    for (const k of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup', 'focusin']) window.addEventListener(k, (e) => { last.push(`${Math.round(e.timeStamp)} ${k} ${e.key ?? ''} ${name(e.target)}${e.isTrusted ? '' : ' made up'}`); if (last.length > 14) last.shift() }, true)
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (d) { if (typeof d === 'string' && d.includes('voice::dictation::stop')) console.log(`STOP ${Math.round(performance.now())} by ${new Error().stack.split('\n').filter((l) => l.includes('page.js') || l.includes('/src/components')).map((l) => l.trim().replace(/\(.*\//, '(')).join(' < ')} || ${last.join(' | ')}`); return send.call(this, d) }
  })
  // WebKit here has no made-up microphone: a silent one of our own.
  if (inWebKit) await ctx.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: Object.assign(new EventTarget(), { getUserMedia: async () => { const c = new AudioContext(); return c.createMediaStreamDestination().stream }, enumerateDevices: async () => [] }) }))
  const p = await ctx.newPage(); p.setDefaultTimeout(8000)
  if (process.env.WHO) p.on('console', (m) => { if (m.text().startsWith('STOP ')) console.log(m.text()) })
  p.on('pageerror', (e) => { bad++; console.log(`PAGE ERROR ${e.message}`) })
  await p.goto(page, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first().waitFor({ timeout: 60000 })
  const lit = (name = 'word') => p.evaluate((k) => { const h = CSS.highlights.get(`voice-read-${k}`); return h ? [...h].map((r) => r.toString()).join('|') : '' }, name)
  const where = () => p.evaluate(() => { const r = [...(CSS.highlights.get('voice-read-word') ?? [])][0]; if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })
  const until = async (f, what, ms = 8000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { last = await f(); if (last) return last; await p.waitForTimeout(40) } throw new Error(`${what} (last: ${JSON.stringify(await lit())})`) }
  /** The middle of a word in the reply. */
  const at = (word, nth = 0) => p.evaluate(([w, k]) => { const w1 = document.createTreeWalker([...document.querySelectorAll('[data-message-role="assistant"] .chat-prose')].at(-1), NodeFilter.SHOW_TEXT); let i = k; for (let t = w1.nextNode(); t; t = w1.nextNode()) for (let o = t.data.indexOf(w); o !== -1; o = t.data.indexOf(w, o + 1)) if (i-- === 0) { const r = document.createRange(); r.setStart(t, o); r.setEnd(t, o + w.length); t.parentElement.scrollIntoView({ block: 'center' }); const b = r.getClientRects()[0]; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } } return null }, [word, nth])
  const step = async (label, f) => { try { const s = await f(); console.log(`ok    ${scheme}${phone ? ' phone' : ''}: ${label}${s ? ` (${s})` : ''}`) } catch (e) { bad++; console.log(`FAIL  ${scheme}${phone ? ' phone' : ''}: ${label}: ${e.message.split('\n')[0].slice(0, 300)}`) } await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-${label.replace(/\W+/g, '-')}.png` }).catch(() => {}) }
  const press = (pt) => (phone ? p.touchscreen.tap(pt.x, pt.y) : p.mouse.click(pt.x, pt.y))
  const send = async (text) => { await p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first().click(); const box = p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first(); await p.getByRole('button', { name: /sonnet|gpt|model/i }).locator('visible=true').first().waitFor({ timeout: 20000 }).catch(() => {}); for (let i = 0; i < 5; i++) { if (!(await box.innerText()).trim()) { await box.click(); await p.keyboard.type(text); await p.waitForTimeout(200) } await p.getByRole('button', { name: 'send message' }).locator('visible=true').first().click(); if (await p.locator('[data-message-role="user"]', { hasText: text }).first().waitFor({ timeout: 3000 }).then(() => true, () => false)) return } throw new Error('not sent') }
  /** The word is in the chat's view, and stays there. */
  const along = async () => { const seen = async () => p.evaluate(() => { const r = [...(CSS.highlights.get('voice-read-word') ?? [])][0]; const l = document.querySelector('[data-message-list]')?.getBoundingClientRect(); if (!r || !l) return false; const b = r.getBoundingClientRect(); return b.top >= l.top && b.bottom <= l.bottom }); await until(seen, 'the chat did not go along', 4000); await p.waitForTimeout(1500); need(await seen(), 'it was pulled away again') }
  return { p, ctx, along, lit, where, until, at, step, press, send }
}
const button = (p, name) => p.getByRole('button', { name, exact: true }).locator('visible=true').first()

async function words(scheme, phone) {
  const { p, ctx, along, lit, where, until, at, step, press, send } = await open(scheme, phone)
  await step('a reply', async () => { await send('Tell me about the garden'); await p.locator('[data-message-role="assistant"]', { hasText: 'That is the whole garden.' }).waitFor({ timeout: 20000 }); await button(p, 'Read aloud').waitFor() })
  await step('words light up one after another', async () => { await button(p, 'Read aloud').click(); const seen = []; const end = Date.now() + 4500; while (Date.now() < end) { const w = await lit(); if (w && seen.at(-1) !== w) seen.push(w); await p.waitForTimeout(30) } need(seen.join(' ').startsWith('The garden The garden has a red'), seen.join(' ')); need(seen.includes('https://example.com/plans/garden-2026'), 'the address is not lit'); return seen.join(' ') })
  await step('the chat goes along from the first word', along)
  await step('a click reads on from there, in sound that is there', async () => { const calls = said.length; const pt = await at('plants'); await press(pt); await until(async () => (await lit()) === 'plants.', 'not at the word', 1500); return `${said.length - calls} new calls` })
  await step('a click further down', async () => { await press(await at('apple', 1)); await until(async () => (await lit()) === 'apple', 'not at the word', 1500); await until(async () => (await lit()) === 'tree', 'it does not go on') })
  if (!phone) await step('the word under the mouse', async () => { const pt = await at('pear', 1); await p.mouse.move(pt.x, pt.y); await until(async () => (await lit('hover')) === 'pear', 'not marked') })
  await step('code keeps its click', async () => { const before = said.length; await press(await at('trees')); await p.waitForTimeout(500); need(said.length === before, 'it read on from the code') })
  await step('the page goes along', async () => { await press(await at('Bed 9')); await until(async () => /Bed|9/.test(await lit()), 'not there'); const top = await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop); await until(async () => (await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop)) > top + 40, 'it stood still', 40000); const w = await where(); need(w.y > 60 && w.y < (phone ? 760 : 740), `the word is at ${w.y}`) })
  if (!phone) await step('and leaves somebody who scrolls alone', async () => { const before = await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop); await p.locator('[data-message-list]').first().hover(); await p.mouse.wheel(0, -4000); await p.waitForTimeout(200); need((await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop)) < before, 'nothing scrolled'); await p.waitForTimeout(3600); const top = await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop); await p.waitForTimeout(2500); need((await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop)) === top, 'it pulled the page back') })
  if (!phone) await step('a jump by a button is not undone', async () => { await press(await at('Bed 3')); await until(async () => /Bed|3/.test(await lit()), 'not there'); await p.waitForTimeout(1200); const top = await p.evaluate(() => { const l = document.querySelector('[data-message-list]'); l.scrollTo({ top: 0 }); return l.scrollTop }); await p.waitForTimeout(2500); need(Math.abs((await p.evaluate(() => document.querySelector('[data-message-list]').scrollTop)) - top) < 5, 'it pulled the page back') })
  if (!phone) await step('two clicks select a word and read nothing', async () => { const pt = await at('herbs', 9); const calls = said.length; const was = await p.evaluate(() => 0); await p.mouse.dblclick(pt.x, pt.y); await p.waitForTimeout(700); need((await p.evaluate(() => getSelection().toString().trim())) === 'herbs', 'not selected'); need(!said.slice(calls).some((t) => t.startsWith('herbs')), 'it read from there'); await p.evaluate(() => getSelection().removeAllRanges()); return String(was) })
  await step('stop puts the light out', async () => { await button(p, 'Stop reading aloud').click(); await p.waitForTimeout(200); need(!(await lit()) && !(await lit('block')) && !(await lit('hover')), 'still lit') })
  timed = false
  await step('a voice without times', async () => { await button(p, 'Read aloud').click(); await until(async () => (await lit()) === 'garden', 'no light'); await p.waitForTimeout(1000); const calls = said.length; await press(await at('wall')); await until(async () => (await lit()) === 'wall.', 'not at the word'); await until(async () => said.length > calls, 'it did not ask again'); need(said.slice(calls).some((s) => s.startsWith('wall.')), said.slice(calls).join(' / ')); await button(p, 'Stop reading aloud').click() })
  timed = true
  if (!phone) {
    await step('only what is selected', async () => { await p.evaluate(() => { const li = [...document.querySelectorAll('[data-message-role="assistant"] .chat-prose li')].at(-1); const r = document.createRange(); r.selectNodeContents(li); getSelection().removeAllRanges(); getSelection().addRange(r); li.scrollIntoView({ block: 'center' }) }); await button(p, 'Read selection').click(); await until(async () => (await lit()) === 'The', 'no light'); const w = await where(); const box = await p.evaluate(() => { const b = [...document.querySelectorAll('[data-message-role="assistant"] .chat-prose li')].at(-1).getBoundingClientRect(); return [b.top, b.bottom] }); need(w.y > box[0] && w.y < box[1], 'another "The" is lit'); await button(p, 'Stop reading aloud').click(); await p.evaluate(() => getSelection().removeAllRanges()) })
    await step('while it is still written', async () => { await button(p, 'Voice chat').click(); await send('slow please'); await until(async () => await lit(), 'no light', 25000); const w = await lit(); await until(async () => (await lit()) && (await lit()) !== w, 'it stands'); await button(p, 'Voice chat on').click(); await p.waitForTimeout(200); need(!(await lit()), 'still lit') })
  }
  await ctx.close()
}

async function player(scheme, phone) {
  const { along, p, ctx, lit, until, at, step, press, send } = await open(scheme, phone)
  const audio = () => p.evaluate(() => window.__audio && { rate: window.__audio.playbackRate, volume: window.__audio.volume, paused: window.__audio.paused, at: window.__audio.currentTime })
  await p.evaluate(() => { const Real = window.Audio; window.Audio = function (...a) { return (window.__audio = new Real(...a)) } })
  const bar = p.locator('.voice-player').locator('visible=true').first()
  await step('the player stands above the box', async () => { await send('Tell me about the garden'); await p.locator('[data-message-role="assistant"]', { hasText: 'That is the whole garden.' }).waitFor({ timeout: 20000 }); await button(p, 'Read aloud').click(); await bar.waitFor(); await until(async () => await lit(), 'no light'); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-player.png` }) })
  await step('the chat goes along from the first word', async () => { await along(); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-player-reads.png` }) })
  await step('pause and go on', async () => { await button(p, 'Pause reading').click(); await p.waitForTimeout(200); const a = await audio(); await p.waitForTimeout(600); const b = await audio(); need(b.paused && a.at === b.at, JSON.stringify([a, b])); need(await lit(), 'the word went out'); await button(p, 'Go on reading').click(); await until(async () => !(await audio()).paused, 'it stands') })
  if (!phone) await step('two clicks select a word, and the reading stays where it is', async () => { await button(p, 'Pause reading').click(); await p.waitForTimeout(300); const was = await lit(), calls = said.length; const pt = await at('plants'); await p.mouse.dblclick(pt.x, pt.y); await p.waitForTimeout(700); need((await p.evaluate(() => getSelection().toString().trim())).startsWith('plants'), 'nothing is selected'); need(await lit() === was && said.length === calls && (await audio()).paused, `it went to ${await lit()}`); await p.evaluate(() => getSelection().removeAllRanges()); await button(p, 'Go on reading').click() })
  await step('faster at once, without new sound', async () => { const calls = said.length; await bar.getByRole('combobox', { name: 'Speed' }).click(); await p.getByRole('option', { name: /1[.,]5×/ }).click(); await until(async () => (await audio()).rate === 1.5, 'the same speed'); need(said.length <= calls + 1, 'it made the sound again') })
  if (!phone) await step('quieter', async () => { await bar.getByRole('slider', { name: 'Volume' }).fill('0.4'); await until(async () => (await audio()).volume === 0.4, 'as loud') })
  await step('it fills its line, and its speed menu brings up no second one', async () => { const box = await bar.boundingBox(); need(box.width > 250, `only ${box.width} wide`); await bar.getByRole('combobox', { name: 'Speed' }).click(); await p.waitForTimeout(1000); need((await p.locator('.voice-player').locator('visible=true').count()) === 1, 'a second player'); await p.keyboard.press('Escape'); await p.waitForTimeout(300); const cut = await bar.evaluate((b) => [...b.querySelectorAll('button, input:not([aria-hidden=true])')].filter((e) => { const r = e.getBoundingClientRect(); if (!r.width) return false; const at = document.elementFromPoint(r.right - 3, r.top + r.height / 2); return !(at && e.contains(at)) }).map((e) => e.getAttribute('aria-label'))); need(!cut.length, `cut off: ${cut}`) })
  if (!phone) await step('back to the word', async () => { await press(await at('Bed 9')); await until(async () => /Bed|9/.test(await lit()), 'not there'); await p.locator('[data-message-list]').first().hover(); await p.mouse.wheel(0, -5000); const back = bar.getByRole('button', { name: 'To the word' }); await back.waitFor(); await p.screenshot({ path: `${shots}/${scheme}-player-away.png` }); await back.click(); await p.waitForTimeout(1200); need(!(await back.count()), 'still away') })
  await step('it follows when the chat is out of sight', async () => { await p.keyboard.press('ControlOrMeta+k'); await p.locator('.voice-player-elsewhere').waitFor(); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-player-elsewhere.png` }); await p.keyboard.press('Escape'); await p.locator('.voice-player-elsewhere').waitFor({ state: 'hidden' }) })
  await step('stop', async () => { await button(p, 'Stop reading aloud').click(); await bar.waitFor({ state: 'hidden' }); need(!(await lit()), 'still lit') })
  await step('and it is kept for the next time', async () => { await button(p, 'Read aloud').click(); await until(async () => (await audio()).rate === 1.5, 'the speed is forgotten'); await button(p, 'Stop reading aloud').click() })
  await ctx.close()
}

async function settings(scheme, phone) {
  const { p, ctx, lit, until, step, send } = await open(scheme, phone)
  const card = p.locator('section', { hasText: 'How you like it read' }).last()
  // A phone keeps the sections behind a button.
  const section = async (name) => { const to = p.getByRole('button', { name }).locator('visible=true').first(); if (phone) await p.getByRole('button', { name: /expand sections/i }).click({ timeout: 15000 }); await to.click({ timeout: 15000 }) }
  await step('the settings card', async () => { await p.goto(`${url}#/worker/voice/voice`); await section(/^Read aloud/); await card.waitFor(); await card.getByText('Demo Voices · Clear 2').waitFor(); await card.scrollIntoViewIfNeeded(); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-settings.png`, fullPage: false }) })
  await step('what is chosen goes with the reading', async () => { await card.getByRole('combobox', { name: 'Reading speed' }).click(); await p.getByRole('option', { name: /1[.,]25×/ }).click(); await card.getByRole('combobox', { name: 'Reading language' }).click(); await p.getByRole('option', { name: 'German' }).click(); await card.getByRole('switch', { name: 'Read code' }).click(); const kept = JSON.parse(await p.evaluate(() => localStorage.getItem('iii-voice-reading'))); need(kept.speed === 1.25 && kept.language === 'de' && kept.code === true && Object.keys(kept).length === 3, JSON.stringify(kept))
    await p.goto(url); await p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first().waitFor(); await send('Tell me about the garden'); await p.locator('[data-message-role="assistant"]', { hasText: 'That is the whole garden.' }).waitFor({ timeout: 20000 }); await button(p, 'Read aloud').click(); await until(async () => await lit(), 'no light'); need(prepared.at(-1).code === true && prepared.at(-1).tables === true, JSON.stringify(prepared.at(-1))); need(spoken.at(-1).language === 'de' && spoken.at(-1).speed === 1, JSON.stringify(spoken.at(-1))); await button(p, 'Stop reading aloud').click() })
  await step('off means gone, and on again brings it back', async () => {
    const look = () => p.evaluate(() => window.dispatchEvent(new Event('focus'))); const mics = () => p.getByRole('button', { name: 'Dictate' }).locator('visible=true').count(); const readers = () => p.locator('.voice-reply-action, .voice-turn-summary, .voice-player').count()
    try {
      need(await mics() === 1, `${await mics()} mics at first`)
      parts = { dictation: false, read_aloud: false, voice_chat: false }; await look()
      await until(async () => (await mics()) === 0 && (await readers()) === 0, 'something stayed'); await p.keyboard.press('Alt+Shift+D'); await p.waitForTimeout(700); need(!(await p.locator('.voice-recording-bar, .voice-pill').count()), 'the key still listens')
      await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-all-off.png` })
      parts = { ...ALL_ON, dictation: false }; await look(); await until(async () => (await readers()) > 0, 'reading is not back'); need(await mics() === 0, 'a mic came along')
      parts = { ...ALL_ON, read_aloud: false }; await look(); await until(async () => (await mics()) === 1, 'the mic is not back'); const row = p.locator('.voice-turn-summary').locator('visible=true').first(); await row.getByRole('button', { name: /^Voice chat/ }).waitFor(); need(!(await row.getByRole('button', { name: 'Read aloud' }).count()) && !(await p.locator('.voice-reply-action').count()), 'reading aloud stayed')
      // Switched off in the middle of a sentence.
      heard = 'said before the switch'; await p.getByRole('button', { name: 'Dictate' }).locator('visible=true').first().click(); await p.locator('.voice-recording-bar, .voice-pill').first().waitFor(); await p.waitForTimeout(900); parts = { ...ALL_ON, dictation: false }; await look()
      await until(async () => /said before the switch/i.test(await p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first().innerText()), 'what was said is lost'); need(await mics() === 0, 'the mic stayed')
    } finally { parts = ALL_ON }
    await look(); await until(async () => (await mics()) === 1, 'the mic is not back')
    await p.goto(`${url}#/worker/voice/voice`); await section(/^Setup/); await p.getByRole('switch', { name: 'Voice chat' }).waitFor(); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-switches.png` })
  })
  await ctx.close()
}

async function mic(scheme, phone) {
  const { p, ctx, until, step, press, send } = await open(scheme, phone)
  const field = p.locator('.voice-field-mic'); const dictate = field.getByRole('button', { name: 'Dictate' })
  const middle = async (l) => { const b = await l.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  // Any box will do: the console's own, in a dialog, and made-up ones for the kinds that get none.
  const put = (attrs, id) => p.evaluate(([a, i]) => { document.getElementById(i)?.remove(); const t = document.createElement('textarea'); t.id = i; Object.assign(t.style, { position: 'fixed', left: '20px', top: '90px', width: '300px', height: '90px', zIndex: 40, background: 'var(--color-panel)', border: '1px solid var(--color-edge)' }); for (const [k, v] of Object.entries(a)) t.setAttribute(k, v); document.body.append(t); t.focus() }, [attrs, id])
  await step('no mic without a box', async () => { await p.waitForTimeout(500); need(!(await field.count()), 'there is one') })
  await step('it comes with the cursor', async () => { await put({}, 'note'); await field.waitFor(); const b = await field.boundingBox(); need(b.x + b.width <= 320 && b.y + b.height <= 180 && b.x > 280, JSON.stringify(b)) })
  await step('what is said goes in at the cursor', async () => { await p.keyboard.type('Bring the bread'); for (let i = 0; i < 6; i++) await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(1500); heard = 'fresh'; await press(await middle(dictate)); await p.locator('.voice-field-mic .is-listening').waitFor(); await p.waitForTimeout(700); need(!(await p.locator('.voice-recording-bar, .voice-live').count()) && !(await p.locator('.voice-composer-action [data-status="listening"], .voice-composer-action .is-listening').count()), 'the chat shows it too'); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-mic-listens.png` }); await press(await middle(dictate)); await until(async () => /fresh/.test(await p.locator('#note').inputValue()), 'nothing came'); const v = await p.locator('#note').inputValue(); need(/^Bring the ?fresh ?\s*bread$/.test(v), v); return v })
  await step('thrown away', async () => { await p.waitForTimeout(700); const v = await p.locator('#note').inputValue(); await p.locator('#note').focus(); await field.waitFor(); heard = 'NO'; await press(await middle(dictate)); await p.locator('.voice-field-mic .is-listening').waitFor(); await p.waitForTimeout(500); await press(await middle(field.getByRole('button', { name: 'Cancel dictation' }))); await p.waitForTimeout(500); need((await p.locator('#note').inputValue()) === v, 'it changed') })
  await step('Escape ends it and nothing else', async () => { await put({}, 'note'); await field.waitFor(); heard = 'NO'; await press(await middle(dictate)); await p.locator('.voice-field-mic .is-listening').waitFor(); await p.locator('#note').focus(); await p.keyboard.press('Escape'); await p.locator('.voice-field-mic .is-listening').waitFor({ state: 'hidden' }); need(!(await p.locator('#note').inputValue()), 'it wrote') })
  await step('out of sight it is still shown, and finishes into its box', async () => { await p.goto(`${url}#/worker/voice/voice`); await p.getByRole('switch').or(p.getByText('Who listens')).first().waitFor(); await put({}, 'note'); await field.waitFor(); heard = 'from the pill'; await press(await middle(dictate)); await p.locator('.voice-field-mic .is-listening').waitFor(); need(!(await p.locator('.voice-pill').count()), 'the pill is there beside the mic'); await p.evaluate(() => { document.getElementById('note').style.top = '-400px' }); await p.locator('.voice-pill').waitFor(); await press(await middle(p.locator('.voice-pill').getByRole('button', { name: 'Finish dictation' }))); await until(async () => /from the pill/.test(await p.locator('#note').inputValue()), 'nothing came') })
  await p.goto(url); await p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first().waitFor()
  if (!phone) await step('by the keyboard alone', async () => { await put({}, 'note'); await field.waitFor(); heard = 'by keys'; await dictate.focus(); await p.keyboard.press('Enter'); await p.locator('.voice-field-mic .is-listening').waitFor(); await p.waitForTimeout(400); await dictate.focus(); await p.keyboard.press('Enter'); await until(async () => /by keys/.test(await p.locator('#note').inputValue()), 'nothing came') })
  for (const [name, attrs] of [['code', { spellcheck: 'false' }], ['read-only', { readonly: '' }], ['one that says no', { 'data-dictation': 'off' }]]) await step(`none for ${name}`, async () => { await put(attrs, 'note'); await p.waitForTimeout(400); need(!(await field.count()), 'there is one') })
  await p.evaluate(() => document.getElementById('note')?.remove())
  if (!phone) await step('in a dialog of the console', async () => {
    await send('Hello'); await p.locator('[data-message-role="assistant"]').first().waitFor(); await p.waitForTimeout(800)
    const names = []; const dialog = p.getByRole('dialog').locator('visible=true').first()
    const more = p.getByRole('button', { name: /details|rename|conversation (menu|options|actions)|more/i }).locator('visible=true')
    for (let i = 0; i < Math.min(await more.count(), 8); i++) { const b = more.nth(i); names.push(await b.getAttribute('aria-label') ?? await b.innerText()); await b.click({ timeout: 1500 }).catch(() => {}); await p.waitForTimeout(300); const item = p.getByRole('menuitem', { name: /details|describe|description/i }).first(); if (await item.isVisible().catch(() => false)) await item.click(); await p.waitForTimeout(400); if (await dialog.locator('textarea').first().isVisible().catch(() => false)) break; await p.keyboard.press('Escape') }
    const box = dialog.locator('textarea').first(); need(await box.isVisible().catch(() => false), `no dialog with a box; buttons: ${names.join(', ')}`)
    await box.click(); await field.waitFor(); heard = 'said in a dialog'; await press(await middle(dictate)); await p.locator('.voice-field-mic .is-listening').waitFor(); need(await box.isVisible(), 'the dialog closed'); await p.waitForTimeout(500); await press(await middle(dictate)); await until(async () => /said in a dialog/.test(await box.inputValue()), 'nothing came') })
  await ctx.close()
}
async function rec(scheme, phone) {
  // The console from source: the released one doesn't lend its Send yet.
  const { p, ctx, until, step: plain, press, send } = await open(scheme, phone, recUrl)
  const mid = async (l) => { let b = null; for (let i = 0; i < 40 && !b; i++) { b = await l.boundingBox({ timeout: 500 }).catch(() => null); if (!b) await p.waitForTimeout(100) } return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const box = p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first(); const text = () => box.innerText().then((t) => t.trim())
  const name = (l) => p.getByRole('button', { name: l, exact: true }).locator('visible=true').first()
  const start = async () => { await press(await mid(p.locator('.voice-composer-btn').locator('visible=true').first())); await name('Finish dictation').waitFor(); await p.waitForTimeout(700) }
  const wipe = async () => { await box.click(); await p.keyboard.press('ControlOrMeta+a'); await p.keyboard.press('Backspace'); await p.waitForTimeout(150) }
  // Put the caret right before a word, checked, not by counting ArrowLefts: in
  // dark a rapid press now and then dropped, so the caret landed a char inside
  // the next word and the dictation merged into it.
  const caretAt = () => box.evaluate((el) => { const s = getSelection(); if (!s.rangeCount) return -1; const r = document.createRange(); r.selectNodeContents(el); r.setEnd(s.getRangeAt(0).startContainer, s.getRangeAt(0).startOffset); return r.toString().length })
  const caretBefore = async (word) => { const want = (await text()).indexOf(word); await box.click(); await p.keyboard.press('End'); for (let i = 0; i < 60; i++) { if ((await caretAt()) === want) return; await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(25) } throw new Error(`the caret would not settle before ${word} (at ${await caretAt()}, want ${want})`) }
  // What an earlier step left behind is none of the next one's business.
  const calm = async () => { breaks = ''; slow = 0; for (const l of ['Cancel dictation', 'Discard dictation', 'Throw the dictation away', 'Close']) await name(l).click({ timeout: 300 }).catch(() => {}); await p.waitForTimeout(200) }
  const step = (label, f, goesOn = false) => plain(label, async () => { if (!goesOn) await calm(); return f() })
  const user = (t) => p.locator('[data-message-role="user"]', { hasText: t }).first()
  await step('speak and send in one press', async () => { heard = 'and some milk'; await box.click(); await p.keyboard.type('Bring bread'); await start(); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-rec-bar.png` }); await press(await mid(name('Send with what you said'))); await user('Bring bread and some milk').waitFor(); need(!(await text()), 'the draft is still there') })
  if (!phone) {
    await step('Enter takes the words along', async () => { heard = 'by Enter'; await wipe(); await p.keyboard.type('Sent'); await start(); await box.focus(); await p.keyboard.press('Enter'); await user('Sent by Enter').waitFor() })
    await step('Finish and then Enter sends the words once', async () => { heard = 'just once'; slow = 900; await wipe(); await p.keyboard.type('Say it'); await start(); await press(await mid(name('Finish dictation'))); await box.focus(); await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await user('Say it just once').waitFor(); slow = 0; await p.waitForTimeout(800); const n1 = await p.locator('[data-message-role="user"]', { hasText: 'just once' }).count(); need(n1 === 1, `${n1} messages have the words`); need(!(await text()), `the draft holds ${await text()}`) })
    await step('Escape ends the recording and not the agent', async () => { heard = 'NO'; await send('slow please'); await p.getByRole('button', { name: 'stop generating' }).waitFor(); await start(); await box.focus(); await p.keyboard.press('Escape'); await name('Finish dictation').waitFor({ state: 'hidden' }); await p.waitForTimeout(500); need(!/NO/.test(await text()), 'it wrote it'); need(await p.getByRole('button', { name: 'stop generating' }).isVisible(), 'the agent was stopped') })
    await step('and the next Escape stops the agent', async () => { await p.mouse.move(400, 300); await p.waitForTimeout(500); await p.keyboard.press('Escape'); await p.getByRole('button', { name: 'stop generating' }).waitFor({ state: 'hidden' }) }, true)
    await step('Escape on a button of the bar, with its hint open, ends the recording', async () => { heard = 'NO'; await wipe(); await start(); await box.focus(); await p.keyboard.press('Shift+Tab'); await name('Finish dictation').focus(); await p.waitForTimeout(700); await p.keyboard.press('Escape'); await name('Finish dictation').waitFor({ state: 'hidden', timeout: 5000 }); await p.waitForTimeout(500); need(!/NO/.test(await text()), 'it wrote it') })
    await step('an open menu takes Escape first', async () => { await start(); await p.getByRole('button', { name: /model|gpt/i }).locator('visible=true').first().click({ timeout: 3000 }).catch(() => {}); const pop = p.locator('[role="dialog"], [role="menu"], [role="listbox"]').locator('visible=true').first(); if (!(await pop.isVisible().catch(() => false))) { await p.keyboard.press('Escape'); return 'no menu could be opened over the bar' } await p.keyboard.press('Escape'); await p.waitForTimeout(300); need(await p.locator('.voice-recording-bar, .voice-pill').count(), 'the recording ended too'); await box.focus(); await p.keyboard.press('Escape') })
  }
  if (!phone) await step('a capital letter ends no recording, also after the shortcut was used', async () => { await wipe(); heard = 'NO'; await p.keyboard.press('Alt+Shift+D'); await name('Finish dictation').waitFor(); await p.waitForTimeout(700); await box.focus(); await p.keyboard.press('Escape'); await name('Finish dictation').waitFor({ state: 'hidden' }); await p.waitForTimeout(800); await start(); await box.focus(); await p.keyboard.press('Shift+A'); await p.waitForTimeout(700); need(await p.locator('.voice-recording-bar').count(), 'the recording ended') })
  await step('sound that got lost is written again', async () => { await wipe(); heard = 'all of it'; breaks = 'push'; await start(); await press(await mid(name('Finish dictation'))); await until(async () => /all of it/i.test(await text()), 'nothing came') })
  await step('a dictation that failed is kept', async () => { await wipe(); heard = 'half'; breaks = 'service'; await start(); await press(await mid(name('Finish dictation'))); await name('Try again').waitFor(); need(!(await text()), 'half of it was put in'); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-rec-failed.png` }); breaks = ''; heard = 'the whole sentence'; await press(await mid(name('Try again'))); await until(async () => /the whole sentence/i.test(await text()), 'nothing came') })
  await step('a microphone that goes away says so', async () => { await wipe(); heard = 'x'; await p.evaluate(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); window.__track = s.getAudioTracks()[0]; return s } }); await start(); await p.evaluate(() => { Object.defineProperty(window.__track, 'readyState', { value: 'ended' }); window.__track.dispatchEvent(new Event('ended')) }); await p.getByText('The microphone is gone').first().waitFor(); await press(await mid(name('Cancel dictation'))) })
  if (!phone) {
    const put = () => p.evaluate(() => { document.getElementById('note')?.remove(); const t = document.createElement('textarea'); t.id = 'note'; Object.assign(t.style, { position: 'fixed', left: '20px', top: '90px', width: '300px', height: '90px', zIndex: 40, background: 'var(--color-panel)' }); document.body.append(t); t.focus() })
    const newChat = async () => { await box.click(); await p.keyboard.press('ControlOrMeta+Shift+o'); await until(async () => !(await p.locator('[data-message-role="user"]').locator('visible=true').count()), 'no new chat'); await p.waitForTimeout(500) }
    const back = async () => { const rows = p.locator('[aria-label^="open "]').locator('visible=true'); for (let i = 0; i < await rows.count(); i++) { await rows.nth(i).click(); await p.waitForTimeout(700); if (await p.locator('[data-message-role="user"]').locator('visible=true').count()) return } throw new Error('the first chat is not in the list') }
    await step('the words go in where the caret is, and Send takes the whole sentence', async () => { heard = 'fresh'; await wipe(); await box.click(); await p.keyboard.type('Bring bread now'); await caretBefore('bread'); await start(); await press(await mid(name('Send with what you said'))); await user('Bring fresh bread now').waitFor() })
    // As fast as the browser takes it: the caret on the page at the press is what counts, whatever keys got there.
    await step('the words go in where the caret is, right after a key', async () => {
      heard = 'fresh'
      await p.evaluate(() => { if (window.__watched) return; window.__watched = true; addEventListener('pointerdown', () => { const el = [...document.querySelectorAll('.composer-rich[contenteditable="true"]')].find((e) => e.contains(getSelection().anchorNode)); if (!el) { window.__at = -1; return } const s = getSelection().getRangeAt(0), r = document.createRange(); r.selectNodeContents(el); r.setEnd(s.startContainer, s.startOffset); window.__at = r.toString().length }, true) })
      const line = 'Bring bread now', saw = []
      const missed = [], point = async (l) => { const b = await l.boundingBox({ timeout: 3000 }); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
      for (let round = 0; round < 12; round++) {
        let at = null, where = 'the mic'
        try {
          await wipe(); await p.keyboard.type(line); await p.waitForTimeout(200)
          await p.locator('.voice-recording-bar').waitFor({ state: 'detached' })
          const mic = await point(p.locator('.voice-composer-btn').locator('visible=true').first())
          for (let i = 0; i < 9; i++) await p.keyboard.press('ArrowLeft')
          await press(mic); at = await p.evaluate(() => window.__at)
          where = 'the recording starts'; await name('Finish dictation').waitFor(); await p.waitForTimeout(400)
          where = 'Finish'; await press(await point(name('Finish dictation')))
          where = 'the words'; await until(async () => /fresh/.test(await text()), 'nothing came')
          saw.push([at, (await text()).indexOf('fresh')])
        } catch (e) {
          // No recording, no word about the caret: said, and tried again.
          missed.push(`round ${round + 1} at ${where}: ${String(e.message).split('\n')[0].slice(0, 120)}; page: ${(await p.locator('.voice-recording-bar, .voice-live, [role=status], [role=alert]').allInnerTexts().catch(() => [])).join(' / ').slice(0, 200)}`)
          await calm()
        }
      }
      if (missed.length) console.log(`note  ${missed.length} of 12 rounds had no dictation: ${missed.join(' | ')}`)
      await wipe()
      const all = saw.map(([at, put]) => `${at}>${put}`).join(' ')
      need(saw.every(([at]) => at === 6), `THE KEYS: the caret was elsewhere at the press: ${all}`)
      need(saw.every(([at, put]) => at === put), `BEHIND THE CARET: ${all}`)
      need(saw.length >= 10, `NO DICTATION in ${missed.length} of 12 rounds; the others: ${all}`)
      return all
    })
    await step('a selected file stays, with words and without', async () => {
      await wipe(); await p.keyboard.type('see ')
      await p.locator('input[type="file"]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('made up') })
      const chip = box.locator('[data-attachment-node]'), shown = (l) => l.first().waitFor({ timeout: 4000 }).then(() => true, () => false)
      if (!(await shown(chip))) return 'NOT TRIED: no file in the box'
      const picked = box.locator('.ProseMirror-selectednode, .composer-chip-range-selected')
      const pick = async () => { await p.locator('.voice-recording-bar').waitFor({ state: 'detached' }); await box.getByText('plan.txt').first().click(); return picked.first().waitFor({ timeout: 3000 }).then(() => true, () => false) }
      if (!(await pick())) { await wipe(); return 'NOT TRIED: the file was not selected' }
      heard = 'NO'; await start(); await press(await mid(name('Cancel dictation'))); await p.waitForTimeout(500)
      const b = await chip.first().boundingBox({ timeout: 3000 }); await p.mouse.click(b.x + b.width + 2, b.y + b.height / 2); await p.keyboard.type('x')
      need(await chip.count() === 1, `THE FILE IS GONE without words: ${await text()}`)
      if (!(await pick())) { await wipe(); return 'without words; NOT TRIED with words: the file was not selected again' }
      heard = 'fresh'; await start(); await press(await mid(name('Finish dictation'))); await until(async () => /fresh/.test(await text()), 'nothing came')
      need(await chip.count() === 1, `THE FILE IS GONE with words: ${await text()}`)
      const said = await text(); await p.screenshot({ path: `${shots}/${scheme}-file-stays.png` }); await wipe(); return said.replace(/\s+/g, ' ')
    })
    await step('a dictation into a text box that failed goes back into that box', async () => { await wipe(); await put(); await p.keyboard.type('Buy '); const own = p.locator('.voice-field-mic').getByRole('button', { name: 'Dictate' }); await p.waitForTimeout(1500); heard = 'half'; breaks = 'service'; await press(await mid(own)); await p.locator('.voice-field-mic .is-listening').waitFor(); await p.waitForTimeout(700); await press(await mid(own)); await name('Try again').waitFor(); breaks = ''; heard = 'some milk'; await press(await mid(name('Try again'))); await until(async () => /some milk/.test(await p.locator('#note').inputValue()), 'it did not come back to the box'); need(!(await text()), `the chat has ${await text()}`); await p.evaluate(() => document.getElementById('note').remove()) })
    await step('a dictation that failed in one chat goes there, also from another', async () => { await wipe(); await p.keyboard.type('First chat:'); heard = 'half'; breaks = 'service'; await start(); await press(await mid(name('Finish dictation'))); await name('Try again').waitFor(); breaks = ''; heard = 'for the first'; await newChat(); await press(await mid(name('Try again'))); await p.waitForTimeout(1500); need(!/for the first/.test(await text()), 'the other chat got it'); await back(); await until(async () => /First chat: for the first/.test(await text()), `the first chat has ${await text()}`) })
    await step('a chat that is left while the words come sends nothing without them', async () => { await wipe(); heard = 'and butter'; slow = 1500; await p.keyboard.type('Only bread'); await start(); await box.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(200); await newChat(); await p.waitForTimeout(2200); slow = 0; await back(); need(!(await user('Only bread').count()), 'the old draft was sent'); await until(async () => /Only bread and butter/.test(await text()), `the draft has ${await text()}`) })
    await step('two chats side by side: the words and Send belong to the first', async () => {
      await wipe(); const boxes = p.locator('.composer-rich[contenteditable="true"]').locator('visible=true')
      await p.keyboard.press('Alt+]'); await p.waitForTimeout(1500)
      if (await boxes.count() < 2) return `NOT TRIED: ${await boxes.count()} message box after the split`
      const [one, two] = [boxes.nth(0), boxes.nth(1)]; const said = (l) => l.innerText().then((t) => t.trim())
      heard = 'for one'; await one.click(); await p.keyboard.type('Words'); await start(); await two.click(); await p.waitForTimeout(300)
      await press(await mid(name('Finish dictation'))); await until(async () => /Words for one/.test(await said(one)), `one has ${await said(one)}, two has ${await said(two)}`)
      const same = (await said(two)) === (await said(one)); need(same || !/for one/.test(await said(two)), 'both have them'); return same ? 'the same chat twice' : 'two chats' })
  }
  if (!phone) await step('a recording whose chat is covered stays in sight', async () => { heard = 'from the pill'; await wipe(); await start(); await p.keyboard.press('ControlOrMeta+k'); await p.locator('.voice-pill').waitFor(); await p.screenshot({ path: `${shots}/${scheme}-rec-pill.png` }); await p.keyboard.press('Escape'); await p.waitForTimeout(700); need(await p.locator('.voice-recording-bar').count(), 'Escape for the palette ended the recording'); need(!(await p.locator('.voice-pill').count()), 'the pill stays beside the bar'); await press(await mid(name('Finish dictation'))); await until(async () => /from the pill/i.test(await text()), 'nothing came') })
  await ctx.close()
}
/** The button under a reply (`registerReplyAction`), in a console that has the place: from the start, and from marked text. */
async function under(scheme, phone) {
  const { p, ctx, along, lit, until, step, send, at, press } = await open(scheme, phone, recUrl)
  const mine = p.locator('.voice-reply-action').locator('visible=true').first()
  await step('a button under the reply reads it, and stops', async () => { await send('Tell me about the garden'); await p.locator('[data-message-role="assistant"]', { hasText: 'That is the whole garden.' }).waitFor({ timeout: 20000 }); await mine.waitFor(); need(await mine.getAttribute('aria-label') === 'Read aloud', await mine.getAttribute('aria-label')); await mine.scrollIntoViewIfNeeded(); await mine.click(); await until(async () => await lit(), 'no light'); await along(); await p.screenshot({ path: `${shots}/${scheme}${phone ? '-phone' : ''}-under.png` }) })
  await step('it still says Stop after the reply was out of the page', async () => { await p.evaluate(() => { const l = document.querySelector('[data-message-list]'); l.scrollTo({ top: l.scrollHeight }) }); await p.waitForTimeout(700); await until(async () => await mine.getAttribute('aria-label').catch(() => '') === 'Stop reading aloud', 'it offers to read'); await mine.click(); await p.waitForTimeout(300); need(!(await lit()), 'still lit'); need(await mine.getAttribute('aria-label') === 'Read aloud', 'it still says Stop') })
  await ctx.close()
}
async function here(scheme, phone) {
  const { p, ctx, lit, until, step, send } = await open(scheme, phone, recUrl)
  await step('read aloud from a marked place', async () => {
    await send('Tell me about the garden'); await p.locator('[data-message-role="assistant"]', { hasText: 'That is the whole garden.' }).waitFor({ timeout: 20000 }); await p.waitForTimeout(800)
    const box = await p.evaluate(() => { const ps = [...document.querySelectorAll('[data-message-role="assistant"] .chat-prose p')]; const el = ps.find((e) => e.textContent.startsWith('Bed 12')); el.scrollIntoView({ block: 'center' }); const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(); const r = document.createRange(); r.setStart(t, 7); r.setEnd(t, 18); const b = r.getBoundingClientRect(); return { x: b.left, y: b.top + b.height / 2, r: b.right } })
    await p.mouse.move(box.x + 1, box.y); await p.mouse.down(); await p.mouse.move(box.r - 1, box.y, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(500)
    await p.screenshot({ path: `${shots}/${scheme}-here-bar.png` })
    const mine = p.locator('.voice-reply-action').locator('visible=true').first(); await mine.scrollIntoViewIfNeeded(); await mine.hover(); await p.getByText('Read aloud from the marked text').first().waitFor()
    await mine.click(); need(await p.evaluate(() => getSelection().toString().startsWith('holds herbs')), 'the mark is gone'); const seen = []; await until(async () => { const w = await lit(); if (w && seen.at(-1) !== w) seen.push(w); return seen.length > 3 }, 'no light'); await p.screenshot({ path: `${shots}/${scheme}-here.png` }); need(seen.join(' ').startsWith('holds herbs'), seen.join(' ')); return seen.join(' ') })
  await ctx.close()
}
/** Finish and Discard of the recording bar under a finger, in WebKit. */
async function taps(scheme) {
  const { p, ctx, until, step } = await open(scheme, true, recUrl)
  const box = p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first(); const text = () => box.innerText().then((t) => t.trim())
  const name = (l) => p.getByRole('button', { name: l, exact: true }).locator('visible=true').first()
  const own = p.locator('.voice-composer-btn').locator('visible=true').first(); await own.waitFor({ timeout: 30000 })
  const tap = async (l) => { if (l === 'Dictate') { const m = await own.boundingBox(); await p.touchscreen.tap(m.x + m.width / 2, m.y + m.height / 2); return } await name(l).waitFor(); await p.waitForTimeout(400); const b = await name(l).boundingBox(); await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2) }
  await step('a tap on Finish', async () => { heard = 'by a tap'; await tap('Dictate'); await p.waitForTimeout(800); await p.screenshot({ path: `${shots}/${scheme}-taps.png` }); await tap('Finish dictation'); await until(async () => /by a tap/i.test(await text()), 'nothing came') })
  await step('a tap on Discard', async () => { await p.waitForTimeout(1200); const was = await text(); heard = 'NO'; if (!(await name('Finish dictation').isVisible().catch(() => false))) await tap('Dictate'); await p.waitForTimeout(800); await tap('Cancel dictation'); await name('Finish dictation').waitFor({ state: 'hidden' }); need((await text()) === was, 'the text changed') })
  await ctx.close()
}
/** A letter with Shift while a recording runs that the mouse started, after the shortcut had started one. */
async function letter(scheme) {
  const { p, ctx, step } = await open(scheme, false, recUrl)
  const box = p.locator('.composer-rich[contenteditable="true"]').locator('visible=true').first(); const bar = p.locator('.voice-recording-bar')
  const own = p.locator('.voice-composer-btn').locator('visible=true').first(); await own.waitFor({ timeout: 30000 })
  const discard = async () => { await p.getByRole('button', { name: 'Cancel dictation' }).locator('visible=true').first().click(); await bar.waitFor({ state: 'hidden' }); await p.waitForTimeout(900) }
  await step('the shortcut starts one, and a tap leaves it listening', async () => { heard = 'NO'; await box.click(); await p.keyboard.press('Alt+Shift+D'); await bar.waitFor(); await p.waitForTimeout(900); await discard() })
  await step('a capital letter ends no recording', async () => { await own.click(); await bar.waitFor(); await p.waitForTimeout(900); await box.focus(); await p.keyboard.press('Shift+A'); await p.waitForTimeout(900); need(await bar.count() && !(await bar.getAttribute('data-status'))?.includes('stopping'), 'the recording ended'); await discard() })
  await step('the held shortcut still finishes as it is let go', async () => { heard = 'by holding'; await box.click(); await p.keyboard.down('Alt'); await p.keyboard.down('Shift'); await p.keyboard.down('D'); await bar.waitFor(); await p.waitForTimeout(1000); await p.keyboard.up('D'); await p.keyboard.up('Shift'); await p.keyboard.up('Alt'); await box.getByText('by holding').waitFor() })
  await ctx.close()
}
for (const [f, d] of [[words, wordsDist], [player, playerDist], [settings, settingsDist], [mic, micDist], [rec, recDist], [under, process.env.UNDER], [here, process.env.HERE], [taps, process.env.TAPS], [letter, process.env.LETTER]]) { if (!d || d === '-') continue; dist = d; observe(); await new Promise((r) => setTimeout(r, 1200)); await f('dark', false); if (f !== here && f !== taps && f !== letter) await f('light', true) }
console.log(bad ? `${bad} BAD` : 'ALL GOOD'); await browser.close(); process.exit(bad ? 1 : 0)
