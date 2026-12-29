import { chromium } from '@playwright/test'
const shots = process.env.SHOTS, page = 'http://127.0.0.1:4199/look-list/settled.html'
const b = await chromium.launch(); let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(58), JSON.stringify(v)) }
for (const [name, q, w] of [['dark', '', 640], ['light', 'theme=light', 640], ['phone', 'width=390', 390]]) {
  const phone = name === 'phone'
  const c = await b.newContext({ viewport: { width: w, height: 940 }, deviceScaleFactor: 2, colorScheme: name === 'light' ? 'light' : 'dark', ...(phone ? { hasTouch: true, isMobile: true } : {}) })
  const p = await c.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  const shot = (n) => p.screenshot({ path: `${shots}/settled-${name}-${n}.png` })
  const ids = () => p.locator('[data-conversation-id]').evaluateAll((l) => l.map((r) => r.dataset.conversationId))
  const header = p.locator('.conversation-group-header[data-shelf="settled"]')
  await p.goto(`${page}?${q}`); await p.locator('[data-conversation-id]').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(500)
  check(`${name}: folded, with how many`, /Settled\s*2/.test(await header.innerText()), await header.innerText())
  check(`${name}: one that asks is in the list`, (await ids()).includes('asks') && !(await ids()).includes('dark'), await ids())
  if (!phone) {
    const row = p.locator('[data-conversation-id="node"]'), before = await row.boundingBox()
    await row.hover(); await p.waitForTimeout(300); await shot('hover')
    const buttons = await row.locator('button:visible').evaluateAll((l) => l.map((x) => x.getAttribute('aria-label')))
    check(`${name}: the check stands where the archive did`, buttons.some((x) => x?.startsWith('settle')) && !buttons.some((x) => x?.startsWith('archive')), buttons)
    check(`${name}: the row keeps its height`, Math.round((await row.boundingBox()).height) === Math.round(before.height), before.height)
    await p.getByLabel('settle Upgrade to Node 24').click(); await p.waitForTimeout(300); await shot('undo')
    check(`${name}: settled at the click`, !(await ids()).includes('node') && /3/.test(await header.innerText()), await header.innerText())
    await p.getByRole('button', { name: /undo/i }).first().click(); await p.waitForTimeout(300)
    check(`${name}: undone`, (await ids()).includes('node'), await ids())
    await p.locator('[data-conversation-id="write"]').hover(); await p.getByLabel('settle Write the release notes').click(); await p.waitForTimeout(300)
    await p.locator('[data-conversation-id="write"]').click(); await p.waitForTimeout(300); await shot('soon')
    check(`${name}: one at work stays, and says when it settles`, (await ids()).includes('write') && /Settles when it’s done/.test(await p.locator('[data-settled-line]').innerText()), await p.locator('[data-settled-line]').innerText())
    await p.locator('[data-settled-line] button').click(); await p.locator('[data-conversation-id="sync"]').click(); await p.waitForTimeout(300)
    await p.locator('[data-conversation-id="sync"]').hover(); await p.getByLabel('settle Sync offline edits').click(); await p.waitForTimeout(300)
    const next = await p.locator('[data-open-chat]').getAttribute('data-open-chat')
    check(`${name}: the open one goes on to the next`, next === 'compare', next)
  }
  await (phone ? header.tap() : header.click()); await p.waitForTimeout(400); await p.locator('[data-conversation-id="dark"]').scrollIntoViewIfNeeded(); await shot('open')
  const under = (await ids()).slice(-3); check(`${name}: opened, the last settled first`, under.indexOf('flaky') >= 0 && under.indexOf('flaky') < under.indexOf('dark'), under)
  if (!phone) {
    await p.locator('[data-conversation-id="flaky"]').click(); await p.waitForTimeout(300)
    check(`${name}: opening it leaves it settled, and the line says so`, await p.locator('[data-settled-line]').isVisible(), await p.locator('[data-settled-line]').innerText()); await shot('line')
    await p.locator('[data-conversation-id="flaky"]').click({ button: 'right' }); await p.waitForTimeout(300); await shot('menu')
    const items = await p.locator('[role="menuitem"]:visible').allInnerTexts(); check(`${name}: the menu has both`, items.some((x) => /^Reopen/.test(x)) && items.some((x) => /^Archive/.test(x)), items); await p.keyboard.press('Escape'); await p.waitForTimeout(300)
    await p.locator('[data-settled-line] button').click(); await p.waitForTimeout(300)
    check(`${name}: reopened`, (await p.locator('[data-settled-line]').count()) === 0, await ids())
  }
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); check(`${name}: nothing sticks out`, wide <= 0, wide)
  check(`${name}: no errors`, errors.length === 0, errors); await c.close()
}
await b.close(); process.exit(bad ? 1 : 0)
