// The chat's three layouts in a running console with a made-up model: an approval,
// a question, Stop and a side chat, at 1280, 700 and 360 px.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const U = 'http://127.0.0.1:27633/', OUT = process.argv[2], ENTRY = 'console-chat-layout'
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', 'ws://127.0.0.1:27630', f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
// The released ADE worker doesn't have the entry yet: the same one as parts.rs.
call('configuration::ensure', { id: ENTRY, name: 'Chat layout', description: 'Which look is drawn', initial_value: null, metadata: { iii_console: 'part' }, schema: { type: ['string', 'null'], pattern: '^(ade:|[^\\s/:]+/)[a-z][a-z0-9-]*$', maxLength: 200, default: null } })
mkdirSync(OUT, { recursive: true })
const LAYOUTS = [['ade:beside', 'own'], ['ade:below', 'below'], ['ade:reading', 'over']]
const SCREENS = [['1280', { width: 1280, height: 800 }, false], ['700', { width: 700, height: 800 }, false], ['360', { width: 360, height: 740 }, true]]
const bad = [], errors = []
const check = (what, ok, more = '') => { console.log(ok ? 'ok  ' : 'BAD ', what, more); if (!ok) bad.push(what) }
const browser = await chromium.launch()
{ const p = await browser.newPage(); await p.goto(U, { timeout: 180000, waitUntil: 'domcontentloaded' }); await p.locator('[contenteditable="true"]').first().waitFor({ timeout: 180000 }); await p.close() }
/** Is a click in the middle of it really its own? And is all of it inside the window? */
const hit = (locator) => locator.evaluate((el) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1 && (el === at || el.contains(at)) })
for (const [size, viewport, phone] of SCREENS) {
  const context = await browser.newContext({ viewport, colorScheme: 'dark', isMobile: phone, hasTouch: phone, deviceScaleFactor: 2 })
  const page = await context.newPage(); page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => errors.push(`${size} ${e.message.slice(0, 160)}`))
  await page.goto(U, { timeout: 90000, waitUntil: 'domcontentloaded' })
  const box = page.locator('[contenteditable="true"]').first(); await box.waitFor({ timeout: 60000 })
  await page.waitForFunction(() => /GPT-6/.test(document.body.textContent), undefined, { timeout: 60000 })
  // As another device would: the open page has to follow the engine.
  const choose = async (key) => { call('configuration::set', { id: ENTRY, value: key }); await page.waitForFunction((k) => JSON.parse(localStorage.getItem('iii-part:console-chat-layout') ?? '{}').choice === k, key, { timeout: 15000 }) }
  const send = async (text) => { await box.click(); await page.keyboard.insertText(text); await page.keyboard.press('Enter') }
  const panel = page.locator('[data-context-pane-button]').first()
  const open = async () => { if (await panel.getAttribute('aria-expanded') !== 'true') await panel.click(); await page.waitForTimeout(400) }
  const panelBox = () => page.locator('aside[data-drawer="open"], aside[data-panel-below]:not([data-collapsed]), [data-side-panel-drawer]').first()
  for (const [key, name] of LAYOUTS) {
    const at = `${name} ${size}:`
    try {
    await choose(key)
    if (await page.getByRole('button', { name: /^New chat/ }).count()) await page.getByRole('button', { name: /^New chat/ }).first().click().catch(() => {})
    await box.waitFor(); await send(`slow please (${name} ${size})`)
    const stop = page.getByRole('button', { name: 'stop generating' }).first(); await stop.waitFor()
    if (!phone) { await open(); check(`${at} Stop is hit with the panel open`, await hit(stop)); await page.screenshot({ path: `${OUT}/${name}-${size}-stop.png` }) }
    await stop.click(); await stop.waitFor({ state: 'detached' }).catch(() => check(`${at} Stop stops`, false))
    const pane = page.locator('aside[aria-label="Context pane"]').first(), width = async () => Math.round((await pane.boundingBox())?.width ?? 0)
    if (name === 'over' && !phone) {
      if (await panel.getAttribute('aria-expanded') === 'true') await panel.click()
      await page.waitForTimeout(500); check(`${at} closed, nothing of the panel stays at the edge`, await width() === 0, `${await width()} px`); await page.screenshot({ path: `${OUT}/${name}-${size}-closed.png` })
      await panel.click(); await page.waitForTimeout(500); check(`${at} the header's button opens it`, await page.locator('aside[aria-label="Context pane"][data-drawer="open"]').count() === 1)
      await panel.click(); await page.waitForTimeout(500); check(`${at} and closes it`, await panel.getAttribute('aria-expanded') === 'false' && await width() === 0)
    } else if (name === 'own' && size === '1280') check(`${at} the panel stands beside the chat`, await width() >= 280, `${await width()} px`)
    await open(); const opened = await panelBox().count()
    if (phone) await page.keyboard.press('Escape')
    await send('hold it')
    await page.waitForTimeout(500); await open()
    const allow = page.getByRole('button', { name: /^(approve|allow)/i }).first()
    const before = await panel.getAttribute('aria-expanded', { timeout: 2000 }).catch(() => null) === 'true' || await page.getByRole('button', { name: 'Close the context pane' }).count() > 0
    check(`${at} the panel is open and nothing is held yet`, before && await allow.count() === 0); await page.screenshot({ path: `${OUT}/${name}-${size}-before.png` })
    await allow.waitFor({ timeout: 30000 })
    await page.waitForTimeout(700)
    const covers = await page.locator('aside[data-drawer="open"], [data-side-panel-drawer], [aria-label="Close the context pane"]').count()
    check(`${at} the panel over the chat closed when the call was held`, covers === 0, `(a panel was open before: ${opened > 0})`)
    const row = page.locator('[data-chat-session-id]').first()
    await allow.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/${name}-${size}-approval.png` })
    for (const button of await row.getByRole('button', { name: /^(approve|allow|deny|always)/i }).all()) { await button.scrollIntoViewIfNeeded(); check(`${at} "${(await button.innerText()).trim().slice(0, 24)}" is hit`, await hit(button)) }
    await page.screenshot({ path: `${OUT}/${name}-${size}-after.png` })
    // What is typed and the conversation stay when the layout changes.
    await box.click(); await page.keyboard.insertText('half a thought'); await box.evaluate((el) => { el.dataset.same = 'yes' })
    for (const [other] of LAYOUTS) { await choose(other); await page.waitForTimeout(250) }
    await choose(key); await page.waitForTimeout(250)
    check(`${at} what was typed stays, in the same box`, (await box.innerText()).includes('half a thought') && await box.evaluate((el) => el.dataset.same === 'yes'))
    await box.click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Delete')
    await row.getByRole('button', { name: /^deny/i }).first().click().catch(() => {})
    await page.waitForTimeout(800)
    } catch (error) { check(`${at} went through`, false, String(error.message).split('\n').slice(0, 3).join(' ')); await page.screenshot({ path: `${OUT}/${name}-${size}-stopped-here.png` }).catch(() => {}); await page.reload(); await box.waitFor(); await page.waitForFunction(() => /GPT-6/.test(document.body.textContent), undefined, { timeout: 60000 }) }
  }
  if (size === '1280') {
    await choose('ade:below'); await open()
    const aside = page.locator('aside[data-panel-below]'); check('below 1280: the panel stands under the conversation', await aside.evaluate((el) => { const c = document.querySelector('[data-chat-session-id]').getBoundingClientRect(), p = el.getBoundingClientRect(); return p.top >= c.bottom - 1 && Math.abs(p.width - c.width) < 2 }))
    const aside2 = page.getByRole('button', { name: /side chat/i }).first()
    if (await aside2.count()) { await aside2.click(); const own = page.locator('[data-side-chat-view] [contenteditable="true"]').first(); await own.waitFor({ timeout: 20000 }).then(async () => { await own.scrollIntoViewIfNeeded(); check('below 1280: the side chat’s own box is hit', await hit(own)); await page.screenshot({ path: `${OUT}/below-1280-side-chat.png` }) }, () => check('below 1280: a side chat opens in the panel', false)) } else console.log('--   no side chat button found: not tried')
    await page.getByRole('button', { name: 'Settings' }).first().click().catch(() => {}); await page.getByText('Chat layout').first().waitFor({ timeout: 10000 }).then(async () => { await page.getByText('Chat layout').first().scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/settings.png` }); check('Settings has the row', true)
      const pick = page.getByRole('combobox', { name: 'Chat layout' }); await pick.click(); await page.screenshot({ path: `${OUT}/settings-open.png` }); await page.getByRole('option', { name: 'Only the conversation' }).click(); await page.waitForTimeout(1200)
      check('chosen in Settings, the engine has it', call('configuration::get', { id: ENTRY, raw: true }).value === 'ade:reading') }, () => check('Settings has the row', false))
  }
  await context.close()
}
await browser.close(); console.log('page errors:', errors.length ? [...new Set(errors)].join('\n') : 'none'); console.log(bad.length ? `BAD: ${bad.length}` : 'all ok'); process.exit(bad.length || errors.length ? 1 : 0)
