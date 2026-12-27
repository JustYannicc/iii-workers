// node try.mjs URL chromium|firefox|webkit SHOTS: real keys in the rich box, read back from what it reports.
import * as playwright from '@playwright/test'
const [url, name, shots] = process.argv.slice(2)
const browser = await playwright[name].launch(); let bad = 0; const problems = new Set()
const ctx = await browser.newContext({ viewport: { width: 900, height: 900 } })
if (name === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control', WORD = process.platform === 'darwin' ? 'Alt' : 'Control'
let p, box
const said = () => p.evaluate(() => window.said)
const keys = async (...list) => { for (const k of list) await p.keyboard.press(k) }
const type = (t, delay = 0) => p.keyboard.type(t, { delay })
const same = async (what, want) => {
  let got
  for (let i = 0; i < 30; i++) { got = what === 'sent' ? (await said()).sent : what === 'files' ? (await said()).files : (await said()).text; if (JSON.stringify(got) === JSON.stringify(want)) return; await p.waitForTimeout(50) }
  throw new Error(`${what} is ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`)
}
const shows = (selector, n = 1) => p.waitForFunction(([s, c]) => document.querySelectorAll(`.composer-rich ${s}`).length === c, [selector, n], { timeout: 3000 })
// What a person does: copy it elsewhere, paste it here.
const clip = async (t) => { await p.locator('#plain').fill(t); await p.locator('#plain').focus(); await keys(`${MOD}+a`, `${MOD}+c`); await box.focus() }
const open = async () => { await p?.close(); p = await ctx.newPage(); p.setDefaultTimeout(8000); p.on('pageerror', (e) => problems.add(e.message.slice(0, 300))); await p.goto(url); box = p.locator('.composer-rich'); await box.waitFor({ timeout: 30000 }); await box.click() }
const step = async (label, run) => { try { await open(); await run(); console.log(`ok    ${name}: ${label}`) } catch (e) { bad++; console.log(`FAIL  ${name}: ${label}: ${e.message.split('\n').slice(0, 2).join(' ').slice(0, 600)}`); await p.screenshot({ path: `${shots}/${name}-${label.replace(/\W+/g, '-')}.png` }).catch(() => {}) } }

await step('words, and Enter sends them once', async () => { await type('see the apple'); await same('text', 'see the apple'); await keys('Enter'); await same('sent', [{ text: 'see the apple', files: [] }]); await same('text', ''); await type('next'); await same('text', 'next') })
await step('400 letters without a pause', async () => { const t = 'the quick brown fox jumps over the lazy dog, '.repeat(9).trim(); await type(t); await same('text', t) })
await step('Shift+Enter and an empty line', async () => { await type('one'); await keys('Shift+Enter', 'Shift+Enter'); await type('two'); await same('text', 'one\n\ntwo') })
await step('bold and code while typing', async () => { await type('some **bold** and `code` here'); await same('text', 'some **bold** and `code` here'); await shows('strong'); await shows('code') })
await step('a list goes on', async () => { await type('- one'); await keys('Shift+Enter'); await type('two'); await same('text', '- one\n- two'); await shows('li', 2) })
for (const [k, want] of [['(', '(see it)'], ['"', '"see it"'], ['*', '*see it*'], ['`', '`see it`'], ['[', '[see it]'], ["'", "'see it'"]])
  await step(`Select All and ${k}`, async () => { await type('see it'); await keys(`${MOD}+a`); await type(k); await same('text', want); await keys(`${MOD}+z`); await same('text', 'see it') })
await step('Select All and a bracket over two lines', async () => { await type('one'); await keys('Shift+Enter'); await type('two'); await keys(`${MOD}+a`); await type('('); await same('text', '(one\ntwo)') })
await step('Select All and a letter replaces', async () => { await type('see it'); await keys(`${MOD}+a`); await type('x'); await same('text', 'x'); await keys(`${MOD}+z`); await same('text', 'see it') })
await step('Select All and Backspace, then undo', async () => { await type('see **it** now'); await keys(`${MOD}+a`, 'Backspace'); await same('text', ''); await keys(`${MOD}+z`); await same('text', 'see **it** now') })
await step('undo and redo', async () => { await type('one two'); await keys(`${MOD}+z`); const { text } = await said(); await keys(`${MOD}+Shift+z`); await same('text', 'one two'); if (text === 'one two') throw new Error('undo did nothing') })
await step('paste lines', async () => { await clip('one\n\ntwo\nthree'); await keys(`${MOD}+v`); await same('text', 'one\n\ntwo\nthree') })
await step('paste into inline code', async () => { await type('run `foo` out'); for (let i = 0; i < 7; i++) await keys('ArrowLeft'); await clip('one\ntwo'); await keys(`${MOD}+v`); const { text } = await said(); if (!/^run `f?o?o?one twof?o?o?` out$/.test(text)) throw new Error(`text is ${JSON.stringify(text)}`) })
await step('paste code from an editor', async () => { const t = 'if (a) {\n  b()\n}'; await clip(t); await keys(`${MOD}+v`); await same('text', t) })
await step('cut and paste within the box', async () => { await type('one **two** three'); await keys(`${MOD}+a`, `${MOD}+x`); await same('text', ''); await keys(`${MOD}+v`); await same('text', 'one **two** three') })
await step('type in the middle', async () => { await type('one three'); for (let i = 0; i < 5; i++) await keys('ArrowLeft'); await type('two '); await same('text', 'one two three') })
await step('delete a word', async () => { await type('one two three'); await keys(`${WORD}+Backspace`); await type('four'); await same('text', 'one two four') })
await step('double click and type', async () => { await type('banana'); const b = await box.locator('p').first().boundingBox(); await p.mouse.dblclick(b.x + 15, b.y + b.height / 2); await type('pear'); await same('text', 'pear') })
await step('the / menu', async () => { await type('/ti'); await p.getByRole('option').first().waitFor(); await keys('Escape'); await p.getByRole('option').first().waitFor({ state: 'hidden' }); await same('text', '/ti') })
await step('the @ menu puts a file in', async () => { await type('see @app'); await p.getByRole('option', { name: /apple/ }).first().waitFor(); await keys('Enter'); await shows('[data-file-path]'); await type('now'); const { text, sent } = await said(); if (!/apple\.ts/.test(text) || !/now$/.test(text) || sent.length) throw new Error(JSON.stringify({ text, sent })); await keys('Backspace', 'Backspace', 'Backspace', 'Backspace', 'Backspace'); await shows('[data-file-path]', 0) })
await step('a dropped file, deleted and undone', async () => { await type('look at '); await p.evaluate(() => { const el = document.querySelector('.composer-rich'); const d = new DataTransfer(); d.items.add(new File(['made up'], 'notes.txt', { type: 'text/plain' })); const { x, y } = el.getBoundingClientRect(); for (const t of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: d, clientX: x + 5, clientY: y + 5 })) }); await same('files', ['notes.txt']); await keys(`${MOD}+a`, 'Backspace'); await same('files', []); await keys(`${MOD}+z`); await same('files', ['notes.txt']) })
await step('emoji and accents, deleted as in a plain field', async () => { const t = 'Zürich é 👩‍👩‍👧 ok'; await type(t); await same('text', t); await p.locator('#plain').focus(); await type(t); for (let i = 0; i < 4; i++) await keys('Backspace'); const want = await p.locator('#plain').inputValue(); await box.focus(); for (let i = 0; i < 4; i++) await keys('Backspace'); await same('text', want) })
if (name === 'chromium') {
  const cdp = async () => { const c = await ctx.newCDPSession(p); return { set: (text) => c.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }), done: (text) => c.send('Input.insertText', { text }) } }
  await step('Japanese', async () => { const i = await cdp(); await type('a '); for (const t of ['に', 'にほ', 'にほん']) await i.set(t); await i.done('日本'); await same('text', 'a 日本'); for (const t of ['ご', '語']) await i.set(t); await i.done('語'); await same('text', 'a 日本語'); await keys('Enter'); await same('sent', [{ text: 'a 日本語', files: [] }]) })
  await step('Japanese in bold, and given up', async () => { const i = await cdp(); await type('**x** '); await i.set('に'); await i.set(''); await type('b'); await same('text', '**x** b') })
  await step('dead keys', async () => { const i = await cdp(); await type('caf'); await i.set('´'); await i.done('é'); await type(' und '); await i.set('`'); await i.done('à'); await same('text', 'café und à') })
  const dropPicture = () => p.evaluate(() => { const el = document.querySelector('.composer-rich'); const d = new DataTransfer(); d.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })); const { x, y } = el.getBoundingClientRect(); for (const t of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: d, clientX: x + 5, clientY: y + 5 })) })
  const send = () => p.getByRole('button', { name: 'send message' }).locator('visible=true').first().click()
  await step('Send is clicked in the middle of a word', async () => { const i = await cdp(); await type('a '); await i.set('にほ'); await send(); await p.waitForTimeout(400); const { sent, text } = await said(); if (JSON.stringify(sent) !== JSON.stringify([{ text: 'a にほ', files: [] }]) || text !== '') throw new Error(JSON.stringify({ sent, text, shown: await box.innerText() })); const at = await p.evaluate(() => document.activeElement?.getAttribute('aria-label')); await box.click(); await type('next'); await same('text', 'next').catch((e) => { throw new Error(`${e.message}, the keys were at ${at}`) }); await keys('Enter'); await same('sent', [{ text: 'a にほ', files: [] }, { text: 'next', files: [] }]) })
  await step('Send is clicked without an open word, then a click and more', async () => { await type('one'); await send(); await same('sent', [{ text: 'one', files: [] }]); console.log(`note  ${name}: after Send the keys go to ${await p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName)}`); await box.click(); await type('next'); await same('text', 'next') })
  await step('Send in the middle of a word with a picture on its way', async () => { const i = await cdp(); await type('a '); await i.set('にほ'); await dropPicture(); await send(); await p.waitForTimeout(800); const { sent, text } = await said(); console.log(`note  ${name}: ${JSON.stringify({ sent, text })}`); const words = sent.map((m) => m.text).join('|') + text; if (words.replace(/\s+/g, ' ').trim() !== 'a にほ' || sent.length > 1) throw new Error(JSON.stringify({ sent, text })) })
  await step('a picture comes in the middle of a word', async () => { const i = await cdp(); await type('a '); await i.set('に'); await dropPicture(); await p.waitForTimeout(400); await i.set('にほ'); await i.set('にほん'); await i.done('日本'); await p.waitForTimeout(300); await same('files', ['shot.png']); const { text } = await said(); if (text.replace(/\s+/g, ' ').trim() !== 'a 日本') throw new Error(`text is ${JSON.stringify(text)}`) })
  await step('Select All, then a word by input method', async () => { const i = await cdp(); await type('see it'); await keys(`${MOD}+a`); await i.set('に'); await i.done('日'); await same('text', '日') })
}
// The same keys in a plain field and in the box: the words must come out alike.
let seed = 7; const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
for (let round = 1; round <= 8; round++) await step(`the same 120 keys as in a plain field, ${round}`, async () => {
  const list = []; let last = ' '
  for (let i = 0; i < 120; i++) { const r = random(20); if (r < 11) list.push('abcdefgh'[random(8)]); else if (r < 13 && list.length && list.at(-1).length === 1 && last !== ' ') list.push('Space'); else if (r < 15) list.push('Backspace'); else if (r < 17) list.push('ArrowLeft'); else if (r < 18) list.push('ArrowRight'); else if (r < 19) list.push('Delete'); else list.push(`Shift+Arrow${random(2) ? 'Left' : 'Right'}`); last = list.at(-1) }
  await p.locator('#plain').focus(); for (const k of list) await p.keyboard.press(k); const want = await p.locator('#plain').inputValue()
  await box.focus(); for (const k of list) await p.keyboard.press(k)
  await same('text', want).catch((e) => { throw new Error(`${e.message} after ${list.join(' ')}`) })
})
await browser.close(); for (const x of problems) console.log(`page  ${name}: ${x}`); console.log(`${name}: ${bad} failed steps, ${problems.size} page errors`); process.exit(bad ? 1 : 0)
