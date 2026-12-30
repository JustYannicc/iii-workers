// Two pictures in one sentence, the second one pasted first: what stands in the message, and what the agent gets.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const [, , OUT, U, REQUESTS] = process.argv, E = 'ws://127.0.0.1:27630'
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', E, f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000, maxBuffer: 1e8 }))
const browser = await chromium.launch(), context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', deviceScaleFactor: 2 })
const page = await context.newPage(); page.setDefaultTimeout(30000)
const box = page.locator('[contenteditable="true"]').last()
const flat = (t) => (t ?? '').replace(/\s+/g, ' ').trim()
const requests = () => { try { return readFileSync(REQUESTS, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } }
const until = async (what, f, n = 80) => { for (let i = 0; i < n; i++) { const r = await Promise.resolve().then(f).catch(() => null); if (r) return r; await page.waitForTimeout(500) } throw new Error(`did not come: ${what}; ${requests().length} requests, the last: ${JSON.stringify(requests().at(-1)?.messages ?? null).replace(/[A-Za-z0-9+/=]{200,}/g, '…').slice(0, 1500)}`) }
const paste = (file) => box.evaluate(async (editor, { name, title, colour, round }) => {
  const c = document.createElement('canvas'); c.width = 1200; c.height = 700; const x = c.getContext('2d')
  x.fillStyle = '#fff'; x.fillRect(0, 0, 1200, 700); x.fillStyle = colour; x.fillRect(0, 0, 1200, 120)
  x.fillStyle = '#fff'; x.font = 'bold 52px sans-serif'; x.fillText(title, 50, 78)
  for (let i = 0; i < 3; i++) { x.fillStyle = '#ddd'; x.beginPath(); x.roundRect(50 + i * 375, 200, 340, 260, round); x.fill(); x.fillStyle = colour; x.beginPath(); x.roundRect(50 + i * 375, 500, 340, 70, round); x.fill(); x.fillStyle = '#fff'; x.font = 'bold 30px sans-serif'; x.fillText('Buy', 190 + i * 375, 546) }
  const blob = await new Promise((r) => c.toBlob(r, 'image/png')), data = new DataTransfer(); data.items.add(new File([blob], name, { type: 'image/png' }))
  editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
}, file)
const shop = (name) => ({ name, title: 'Garden shop', colour: '#b3261e', round: 0 }), brand = (name) => ({ name, title: 'Harbor bikes', colour: '#1746e8', round: 34 })
const told = {}
let failed = 0
try {
  await page.goto(U, { waitUntil: 'domcontentloaded', timeout: 180000 }); await box.waitFor({ timeout: 180000 }); await page.waitForTimeout(3000)
  // Only the chat: the traces beside it aren't what this is about.
  await page.getByRole('button', { name: /close/i }).last().click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(800)
  for (const [key, a, b] of [['names', shop('shop.png'), brand('bikes.png')], ['same-name', shop('image.png'), brand('image.png')]]) {
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: /^new chat/i }).first().click(); await page.waitForTimeout(1500)
    await page.getByRole('button', { name: /^Harness: / }).first().click(); await page.waitForTimeout(600); await page.screenshot({ path: `${OUT}/${key}-0-who-runs-it.png` })
    await page.getByRole('button', { name: /^Run this chat on Claude Code/ }).first().click(); await page.waitForTimeout(1500); await box.click()
    const before = requests().length, one = flat(await box.innerText())
    await paste(b); await until('the first picture', async () => flat(await box.innerText()) !== one); await page.waitForTimeout(1200)
    await page.keyboard.press('ControlOrMeta+Home'); await page.keyboard.type('Make '); const two = flat(await box.innerText())
    await paste(a); await until('the second picture', async () => flat(await box.innerText()) !== two); await page.waitForTimeout(1200)
    await page.keyboard.type(' look like '); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.press('Backspace'); await page.keyboard.type('. Which of the two do you change, and which one is the example?')
    await page.waitForTimeout(2500); await page.screenshot({ path: `${OUT}/${key}-1-before-sending.png` })
    const typed = flat(await box.innerText())
    await page.getByRole('button', { name: /^(send|queue) message$/i }).last().click()
    const bubble = page.locator('[data-message-role="user"]').last(); await bubble.waitFor()
    const asked = await until('the request', () => requests().slice(before).find((r) => JSON.stringify(r.messages).includes('"image"') && JSON.stringify(r.messages).includes('the example')), 240)
    await page.waitForTimeout(3500); await page.mouse.move(700, 560); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/${key}-2-sent.png` }); await page.screenshot({ path: `${OUT}/${key}-crop.png`, clip: { x: 372, y: 92, width: 900, height: 330 } }); const sent = flat(await bubble.innerText())
    writeFileSync(`${OUT}/${key}-request.json`, JSON.stringify(asked))
    const parts = asked.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]))
    const agent = parts.flatMap((c) => (c.type === 'tool_result' && Array.isArray(c.content) ? c.content : [c.type === 'tool_use' ? { type: 'text', text: `reads ${JSON.stringify(c.input)}` } : c])).filter((c) => c.type !== 'text' || /the example|^reads /.test(c.text)).map((c) => (c.type === 'text' ? c.text : `(${c.type} ${c.source?.data?.length ?? ''})`))
    const session = await page.evaluate(() => localStorage['iii-chat-active'])
    let stored; try { const m = call('session::messages', { session_id: session }); stored = (m.messages ?? m.items ?? m.entries).map((e) => e.message ?? e).filter((x) => x.role === 'user').at(-1).content.map((c) => (c.type === 'text' ? c.text : `(${c.type} ${c.name ?? ''} ${c.attachment_id ?? ''})`)) } catch (e) { stored = String(e.message).slice(0, 200) }
    const keep = (after) => { told[key] = { in_the_box: typed, sent, after_a_reload: after, stored, agent }; writeFileSync(`${OUT}/told.json`, JSON.stringify(told, null, 2)) }
    keep(); await page.reload(); await box.waitFor(); await page.waitForTimeout(1500)
    if (!(await page.locator('[data-message-role="user"]').count())) await page.getByRole('button', { name: /^open I have seen both/i }).first().click({ timeout: 8000 }).catch(() => page.getByText('I have seen both', { exact: true }).first().click())
    await page.locator('[data-message-role="user"]').last().waitFor(); await page.waitForTimeout(3000); await page.screenshot({ path: `${OUT}/${key}-3-after-a-reload.png` })
    const again = flat(await page.locator('[data-message-role="user"]').last().innerText())
    keep(again)
    console.log(key, JSON.stringify(told[key], null, 2))
  }
} catch (e) { failed = 1; console.log('STOPPED', String(e.message).slice(0, 500)); await page.screenshot({ path: `${OUT}/stopped-here.png` }).catch(() => {}) }
writeFileSync(`${OUT}/told.json`, JSON.stringify(told, null, 2)); await browser.close(); process.exit(failed)
