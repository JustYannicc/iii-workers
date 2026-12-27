// node try.mjs URL BROWSER SHOTS: a chat dragged with a real mouse, names with spaces after @, an undone file.
import * as playwright from '@playwright/test'
const [url, name, shots] = process.argv.slice(2)
const browser = await playwright[name].launch(); let bad = 0; const problems = new Set()
const ctx = await browser.newContext({ viewport: { width: 960, height: 700 }, colorScheme: 'dark' }); const MOD = 'ControlOrMeta'
let p, box
const said = () => p.evaluate(() => window.said)
const same = async (what, want) => { let got; for (let i = 0; i < 40; i++) { got = (await said())[what]; if (want instanceof RegExp ? want.test(got) : JSON.stringify(got) === JSON.stringify(want)) return got; await p.waitForTimeout(50) } throw new Error(`${what} is ${JSON.stringify(got)}, wanted ${want instanceof RegExp ? want : JSON.stringify(want)}`) }
const open = async (hash = '') => { await p?.close(); p = await ctx.newPage(); p.setDefaultTimeout(8000); p.on('pageerror', (e) => problems.add(e.message.slice(0, 300))); await p.goto(url + hash); box = p.getByLabel('message composer').first(); await box.waitFor({ timeout: 30000 }); await p.waitForTimeout(400); await box.click() }
const shot = (label) => p.screenshot({ path: `${shots}/${name}-${label.replace(/\W+/g, '-')}.png` }).catch(() => {})
const step = async (label, run, hash) => { try { await open(hash); const note = await run(); console.log(`ok    ${name}: ${label}${note ? ` (${note})` : ''}`) } catch (e) { bad++; console.log(`FAIL  ${name}: ${label}: ${e.message.split('\n').slice(0, 2).join(' ').slice(0, 600)}`) } await shot(label) }
const row = (title) => p.locator(`[aria-label="open ${title}"]`).first()
const drag = async (from, to, held) => { const a = await from.boundingBox(), b = await to.boundingBox(); await p.mouse.move(a.x + 60, a.y + a.height / 2); await p.mouse.down(); await p.mouse.move(a.x + 80, a.y + a.height / 2 + 6, { steps: 4 }); await p.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 12 }); await p.waitForTimeout(250); await held?.(); await p.mouse.up(); await p.waitForTimeout(250) }
const OTHER = 'investigate flaky login test', CHIP = '@session(id="console-7d1e")'
await step('a chat dragged onto the message above the box', async () => { await p.keyboard.type('compare with'); let words = ''; await drag(row(OTHER), p.locator('#words'), async () => { words = await p.locator('body').innerText(); await shot('while a chat is dragged') }); await same('text', `compare with ${CHIP} `); if (!words.includes('drop to mention this chat')) throw new Error('nothing said where it would land'); await p.keyboard.type('and'); await same('text', `compare with ${CHIP} and`) })
await step('a chat dragged into the box itself', async () => { await drag(row(OTHER), box); await same('text', `${CHIP} `); await p.keyboard.press(`${MOD}+z`); await same('text', '') })
await step('the open chat dragged onto itself, and a chat into another field', async () => { await p.keyboard.type('mine'); await drag(row('this chat'), box); await same('text', 'mine'); await drag(row(OTHER), p.locator('#plain')); const v = await p.locator('#plain').inputValue(); if (v !== '') throw new Error(`the plain field got ${v}`) })
await step('a click still opens the chat', async () => { await row(OTHER).click(); await same('opened', ['console-7d1e']) })
await step('@ and a name with a space', async () => { await p.keyboard.type('see @investigate fl'); await p.getByRole('option', { name: /flaky login/ }).first().waitFor(); await shot('a name with a space'); await p.keyboard.press('Enter'); await same('text', `see ${CHIP} `) })
await step('@ in a sentence is sent as it is', async () => { await p.keyboard.type('ask @anna about the trees', { delay: 15 }); await p.waitForTimeout(500); await p.keyboard.press('Enter'); await same('sent', ['ask @anna about the trees']) })
await step('a file taken out and brought back is stored again', async () => { await p.keyboard.press(`${MOD}+a`); await p.keyboard.press('Backspace'); await same('files', []); await p.keyboard.press(`${MOD}+z`); await same('files', [{ name: 'shot.txt', stored: false }]) }, '#file')
await browser.close(); for (const x of problems) console.log(`page  ${name}: ${x}`); console.log(`${name}: ${bad} failed steps, ${problems.size} page errors`); process.exit(bad ? 1 : 0)
