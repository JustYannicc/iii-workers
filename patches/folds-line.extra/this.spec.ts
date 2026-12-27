import { test } from '@playwright/test'
// Yannic's own chat: question, thought, three calls, thought, one word. Pictures, and every gap in pixels.
const thought = (id: string) => ({ id, role: 'thought', content: 'I look for a function that searches Swiss open data.', durationMs: 0, streaming: false, createdAt: 2 })
const call = (id: string, functionId: string, description: string, output: unknown) => ({ id: `e_${id}:1`, role: 'function-call', functionCallId: id, functionId, description, input: { query: 'trees Zurich' }, output, durationMs: 1200, createdAt: 3 })
const chat = [
  { id: 'e_u:0', role: 'user', content: 'Install test. Find a function that searches Swiss open data sets, call it once for "trees Zurich", and answer with only the title of the first result.', createdAt: 1_000 },
  thought('e_a:0'),
  call('c1', 'directory::functions::search', 'Finding a function', { functions: [1] }), call('c2', 'directory::functions::info', 'Reading how it works', { ok: true }), call('c3', 'opendata-swiss::search', 'Searching Swiss open data for "trees Zurich"', { datasets: 10 }),
  thought('e_b:0'),
  { id: 'e_c:0', role: 'assistant', content: 'Trees', stopReason: 'end', createdAt: 10_000, memory: { bank: 'main', memories: 0, memoryIds: [], memoryBanks: [] } },
]
for (const [at, theme, width] of [['dark', 'dark', 1000], ['light', 'light', 1000], ['phone', 'dark', 390]] as const) test(`this chat, ${at}`, async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width, height: 560 }, deviceScaleFactor: 2 })).newPage()
  await page.goto(`http://127.0.0.1:4190/zz-look.html?theme=${theme}`); await page.waitForFunction(() => (window as any).__show); await page.evaluate((m) => (window as any).__show('a', m), chat); await page.waitForTimeout(2500)
  const dir = process.env.SHOTS; await page.screenshot({ path: `${dir}/${at}.png` })
  const gaps = await page.evaluate(() => { // from the last ink of a row to the first of the next, as the eye sees it
    const box = (row: Element) => { const r = document.createRange(); const all = [...row.querySelectorAll('*')].filter((e) => { const s = getComputedStyle(e), b = e.getBoundingClientRect(); return b.height && s.opacity !== '0' && s.visibility !== 'hidden' && !e.closest('[aria-hidden="true"],[inert]') && ([...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()) || parseFloat(s.borderTopWidth) > 0) }).map((e) => e.getBoundingClientRect()); void r; return all.length ? { top: Math.min(...all.map((b) => b.top)), bottom: Math.max(...all.map((b) => b.bottom)), text: row.textContent?.slice(0, 40) } : null }
    const rows = [...(document.querySelector('.chat-message-stack')?.children ?? [])].map(box).filter(Boolean) as { top: number; bottom: number; text: string }[]
    return rows.slice(1).map((row, i) => `${Math.round(row.top - rows[i].bottom)} px between "${rows[i].text}" and "${row.text}"`) })
  console.log(`== ${dir} ${at}\n${gaps.join('\n')}`)
  const line = page.locator('[data-fold-line] button').first(); if (await line.count()) { await line.click(); await page.waitForTimeout(700); await page.screenshot({ path: `${dir}/${at}-open.png` }) }
})
