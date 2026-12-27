// What a folded heading shows: its name whole where there is room, its status in the rows' corner, its buttons there with the pointer.
import { chromium } from '@playwright/test'
const shots = process.env.SHOTS, page = 'http://127.0.0.1:4199/look-list/headings.html'
const b = await chromium.launch(); let bad = 0
const check = (n, ok, v) => { if (!ok) bad += 1; console.log(`${ok ? 'ok ' : 'BAD'} ${n}`.padEnd(58), JSON.stringify(v)) }
const read = (p) => p.locator('.conversation-project-header').evaluateAll((l) => l.map((h) => {
  const box = (e) => e.getBoundingClientRect(), o = box(h), name = h.querySelector('button .truncate'), end = h.querySelector('[data-heading-end]'), mark = end?.querySelector('svg') ?? end
  const pad = mark === end && end ? parseFloat(getComputedStyle(end).paddingRight) : 0
  return { name: name.textContent, cut: name.scrollWidth > name.clientWidth, wide: Math.round(box(name).width), end: end && getComputedStyle(end).opacity === '1' ? { right: Math.round(o.right - box(mark).right + pad), off: Math.round(2 * (box(mark).top + box(mark).height / 2 - o.top - o.height / 2)) / 2 } : null,
    buttons: [...h.querySelectorAll('[data-project-new],[data-project-menu]')].filter((e) => getComputedStyle(e).opacity === '1').map((e) => Math.round(o.right - box(e).right)) }
}))
await Promise.all([['dark', '', 220], ['light', 'theme=light', 220], ['wide', 'width=274', 274], ['phone', 'width=390', 390]].map(async ([name, q, w]) => {
  const c = await b.newContext({ viewport: { width: name === 'phone' ? w : w + 380, height: 640 }, deviceScaleFactor: 2, ...(name === 'phone' ? { hasTouch: true, isMobile: true } : {}) })
  const p = await c.newPage(); p.setDefaultTimeout(15_000); const errors = []; p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  await p.goto(`${page}?${q}`); await p.locator('[data-conversation-id]').first().waitFor({ timeout: 60_000 }); await p.waitForTimeout(500)
  await p.screenshot({ path: `${shots}/h-${name}-open.png` })
  const opened = await read(p); check(`${name}: open, the names have the whole line`, ['Garden planner', 'harbor', 'fieldnotes', 'Tax'].every((n) => opened.some((h) => h.name === n && !h.cut)), opened.map((h) => [h.name, h.cut, h.wide]))
  const corners = await p.evaluate(() => [...document.querySelectorAll('[data-row-time], .conversation-project-more [data-heading-end]')].map((e) => Math.round(document.querySelector('.conversation-project-header').getBoundingClientRect().right - e.getBoundingClientRect().right + parseFloat(getComputedStyle(e).paddingRight))))
  // A phone's rows end in their ⋯.
  if (name !== 'phone') check(`${name}: "N more" ends where the rows do`, new Set(corners).size === 1, corners)
  await p.goto(`${page}?folded&${q}`); await p.locator('.conversation-project-header').first().waitFor(); await p.waitForTimeout(500)
  const rest = await read(p); await p.screenshot({ path: `${shots}/h-${name}-folded.png` })
  const by = (l, n) => l.find((h) => h.name.startsWith(n))
  check(`${name}: short names are whole`, ['harbor', 'fieldnotes', 'Garden planner', 'Tax'].every((n) => !by(rest, n).cut), rest.map((h) => [h.name, h.cut, h.wide]))
  check(`${name}: the status is in the middle of its line`, rest.every((h) => !h.end || Math.abs(h.end.off) <= 0.5), rest.map((h) => h.end))
  if (name === 'phone') check('phone: the buttons are there', rest.every((h) => h.buttons.length >= 1), rest.map((h) => h.buttons))
  else {
    check(`${name}: in the rows' corner, no buttons`, rest.every((h) => (!h.end || h.end.right === 10) && h.buttons.length === 0), rest.map((h) => [h.end?.right, h.buttons]))
    await p.locator('.conversation-project-header', { hasText: 'harbor' }).last().hover(); await p.waitForTimeout(300)
    const over = await read(p), one = over.filter((h) => h.buttons.length); check(`${name}: with the pointer its buttons, not its status`, one.length === 1 && one[0].end === null && !one[0].cut, one)
    const card = await p.locator('[data-folder-card]').evaluateAll((all) => all.map((c) => { const box = c.closest('[data-slot="tooltip-content"]').getBoundingClientRect(); return { left: Math.round(box.left), text: c.innerText.replace(/\s+/g, ' ') } }))
    const line = await p.locator('.conversation-project-header:hover').evaluate((h) => ({ right: Math.round(h.getBoundingClientRect().right), hit: [...h.querySelectorAll('[data-project-new],[data-project-menu]')].map((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }) }))
    check(`${name}: its card stands beside the line, over no button`, card.length === 1 && card[0].left >= line.right && line.hit.every(Boolean), [card, line])
    await p.screenshot({ path: `${shots}/h-${name}-over.png` }); await p.mouse.move(w / 2, 630)
    await p.locator('.conversation-project-header', { hasText: 'Trip' }).hover(); await p.waitForTimeout(400)
    const word = await p.locator('[data-folder-card-status]').allInnerTexts(); check(`${name}: a group's card says the word`, word.length === 1 && /Input/.test(word[0]), word)
    await p.mouse.move(w / 2, 630); await p.waitForTimeout(300)
    // A finger on what stands in the corner is for the heading.
    const under = await p.locator('.conversation-project-header', { hasText: 'Trip' }).evaluate((h) => { const r = h.querySelector('[data-heading-end]').getBoundingClientRect(); const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return at.closest('button')?.hasAttribute('aria-expanded') && !at.closest('[data-project-menu]') })
    check(`${name}: nothing invisible lies on the status`, under === true, under)
    await p.locator('.conversation-project-header button').first().focus(); await p.keyboard.press('Shift'); 
    const held = await read(p); check(`${name}: the heading with the focus keeps its status`, held[0].end !== null && held[0].buttons.length === 0, held[0])
    await p.keyboard.press('Tab'); await p.waitForTimeout(250); const tab = await read(p); check(`${name}: Tab goes to its buttons, and they show`, tab[0].buttons.length >= 1 && tab[0].end === null, tab[0])
    await p.keyboard.press('Enter'); await p.waitForTimeout(400); const open = await read(p); check(`${name}: and stay while a menu is open`, open[0].buttons.length >= 1, open[0])
  }
  check(`${name}: no errors`, errors.length === 0, errors); await c.close()
}))
await b.close(); process.exit(bad ? 1 : 0)
