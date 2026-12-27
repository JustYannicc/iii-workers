import { expect, type Page, test } from '@playwright/test'
const name = process.env.LOOK as string
const F = '```'
let n = 0
const ask = (content: string) => ({ id: `u${++n}`, role: 'user', content, createdAt: 1 })
const say = (content: string, more = {}) => ({ id: `e${++n}:0`, role: 'assistant', content, stopReason: 'end', createdAt: 1, ...more })
const call = (id: string, more = {}) => ({ id: `e_${id}:1`, role: 'function-call', functionCallId: id, functionId: 'shell::run', description: `run ${id}`, input: { command: `echo ${id}` }, output: { ok: true, id }, durationMs: 900, createdAt: 1, ...more })
const LONG = 'The list keeps the line you read where it is. '.repeat(12)
const show = async (page: Page, messages: unknown[], id = 'a') => { await page.evaluate(([i, m]) => (window as any).__show(i, m), [id, messages] as const); await page.waitForTimeout(3500) }
const open = async (page: Page, theme = 'light', width = 900, height = 900) => { await page.setViewportSize({ width, height }); await page.goto(`/zz-look.html?theme=${theme}`); await page.waitForFunction(() => (window as any).__show) }
const shot = (page: Page, what: string) => page.screenshot({ path: `/tmp/pictures/${what}.png` })
const each = async (page: Page, messages: unknown[], then?: (page: Page, at: string) => Promise<void>) => {
  for (const [at, theme, width] of [['light', 'light', 900], ['dark', 'dark', 900], ['narrow', 'light', 390]] as const) { await open(page, theme, width); await show(page, messages); if (then) await then(page, at); await shot(page, at) }
}
const at = (name_: string) => name === name_ ? test : test.skip

at('notes')('notes', async ({ page }) => {
  await each(page, [ask('What did the review say?'), say(['Note', 'Tip', 'Important', 'Warning', 'Caution'].map((k) => `> [!${k.toUpperCase()}]\n> A ${k.toLowerCase()} with \`code\` and a [link](https://example.com).${k === 'Warning' ? '\n>\n> - one\n> - two' : ''}`).join('\n\n') + '\n\n> A plain quote, as before.')])
  await expect(page.getByRole('note')).toHaveCount(5)
})
at('links')('links', async ({ page }) => {
  await open(page)
  await show(page, [ask('Sources?'), say(`[To the end](#the-end) and a claim[^größe].\n\n${`${LONG}\n\n`.repeat(14)}## The end!\n\nLast words.\n\n[^größe]: Where it is from.`), ask('More?'), say(`Another claim[^größe].\n\n[^größe]: Another source.`)])
  const list = page.locator('[data-message-list]')
  await list.evaluate((l) => { l.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); l.scrollTop = 0 }); await page.waitForTimeout(500)
  await page.locator('a[data-footnote-ref]').first().click(); await page.waitForTimeout(500)
  await expect(page.getByText('Where it is from.')).toBeInViewport(); await shot(page, 'at-the-note')
  await page.locator('a[data-footnote-backref]').first().click(); await page.waitForTimeout(500)
  await expect(page.locator('a[data-footnote-ref]').first()).toBeInViewport(); await shot(page, 'back')
  await page.getByRole('link', { name: 'To the end' }).click(); await page.waitForTimeout(500)
  await expect(page.getByRole('heading', { name: 'The end!' })).toBeInViewport()
  expect(page.context().pages()).toHaveLength(1)
})
at('eye')('file names and the eye', async ({ page }) => {
  const text = `Two files:\n\n${F}ts src/app.ts\nexport const a = 1\n${F}\n\n${F}tsx title="a/very/long/path/that/does/not/fit/into/a/narrow/head/of/a/block/ChatView.tsx"\nexport const b = 2\n${F}\n\n${F}ts gone/away.ts\nexport const c = 3\n${F}\n\n${F}sh v1.2\nls\n${F}\n\nThe text for the pull request:\n\n${F}${F}md\n---\nname: x\n---\n# Title\n\nWords with \`code\`.\n\n${F}ts\nconst a = 1\n${F}\n${F}${F}`
  await each(page, [ask('Write it.'), say(text)], async (p, where) => {
    await p.getByRole('button', { name: /app\.ts/ }).click(); await p.getByRole('button', { name: /away\.ts/ }).click()
    expect(await p.evaluate(() => (window as any).__opened)).toEqual(['src/app.ts', 'gone/away.ts'])
    await shot(p, `${where}-source`); await p.getByRole('button', { name: 'Show as finished text' }).click(); await p.waitForTimeout(400)
    await expect(p.getByRole('heading', { name: 'Title' })).toBeVisible()
  })
})
at('mark')('mark', async ({ page }) => {
  await open(page); await show(page, [ask('How?'), say('Run `git switch -c fix/a-b.c` first, then `src/app.ts`.')])
  await page.locator('code', { hasText: 'git switch' }).dblclick()
  expect(await page.evaluate(() => String(getSelection()))).toBe('git switch -c fix/a-b.c'); await shot(page, 'marked')
})
at('opened')('opened rows', async ({ page }) => {
  await open(page); const a = [ask('Go.'), call('one'), say('And then:'), call('two'), call('three'), call('four'), say('Done.')]
  await show(page, a); await page.locator('[data-message-action="toggle"]').first().click(); await page.waitForTimeout(400); await shot(page, 'before')
  await show(page, [ask('Another chat'), call('x')], 'b'); await show(page, a); await shot(page, 'after')
  await expect(page.locator('[data-message-role="function-call"][data-expanded="true"]')).toHaveCount(1)
})
at('table')('table', async ({ page, browserName }) => {
  await each(page, [ask('Compare them.'), say(`Here:\n\n| Tool | Price | Note |\n|:--|--:|---|\n| [One](https://e.x/1) | 5 | **fast** |\n| Two | -3 | \`x|y\`, "q" |\n\n${LONG}`), ask('Again.'), say('| a | b |\n|---|---|\n| 1 | 2 |')], async (p, where) => {
    await p.locator('table').first().hover(); await p.waitForTimeout(300); await shot(p, `${where}-hover`)
    await p.locator('[data-markdown-table] button').first().click(); await p.waitForTimeout(400)
  })
})
at('selection')('selection', async ({ page, context, browserName }) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page); await show(page, [ask('My question'), say(`First [link](https://e.x/a) and **bold**.\n\n1. one\n2. two\n   - deep\n\n${F}ts\nconst a = 1\n\nconst b = 2\n${F}\n\nAfter the code.`), ask('Next'), say('Second reply.')])
  const copied = async (from: string, to: string) => page.evaluate(([f, t]) => {
    const find = (words: string) => { const w = document.createTreeWalker(document.querySelector('[data-message-list]') as Node, 4); let hit: Node | null = null; for (let x = w.nextNode(); x; x = w.nextNode()) if (x.textContent?.includes(words)) hit = hit ?? x; return hit as Text }
    const a = find(f), b = find(t); getSelection()?.setBaseAndExtent(a, a.data.indexOf(f), b, b.data.indexOf(t) + t.length)
    const got: Record<string, string> = {}; const read = (e: ClipboardEvent) => { got.ranges = String(getSelection()?.rangeCount); got.handled = String(e.defaultPrevented); got.text = e.clipboardData?.getData('text/plain') ?? ''; got.html = e.clipboardData?.getData('text/html') ?? '' }
    document.addEventListener('copy', read, { once: true }); document.execCommand('copy'); return got
  }, [from, to] as const)
  for (const [f, t] of [['link', 'bold'], ['link', 'link'], ['First', 'two'], ['one', 'After the code'], ['const a', 'const b'], ['First', 'Second reply']]) console.log(browserName, JSON.stringify([f, t]), JSON.stringify(await copied(f, t), null, 1))
  const par = page.getByText('After the code.'); await par.click({ clickCount: 3 }); await shot(page, `${browserName}-triple`)
})
