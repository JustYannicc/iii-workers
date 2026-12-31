// stories.mjs BEFORE AFTER OUT PART OF: every story of two built Storybooks, both themes, two widths, compared
// byte by byte. A picture that differs is taken twice more on both sides; it counts only if each side
// agrees with itself. STYLE=file.css and STYLED=regexp also take those stories of AFTER with that sheet.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test')
const [before, after, out, part = '0', of = '1'] = process.argv.slice(2); mkdirSync(out, { recursive: true })
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const serve = (dir, port) => createServer((q, r) => { try { const p = decodeURIComponent(new URL(q.url, 'http://x').pathname); const b = readFileSync(join(dir, p)); r.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' }); r.end(b) } catch { r.writeHead(404); r.end() } }).listen(port, '127.0.0.1')
const servers = [serve(before, 7001), serve(after, 7002)]
const ids = (dir) => Object.values(JSON.parse(readFileSync(join(dir, 'index.json'))).entries).filter((e) => e.type === 'story').map((e) => e.id)
const a = new Set(ids(before)), all = ids(after).filter((id) => a.has(id)).sort()
// LEFT_OUT: stories whose screenshot never comes within 30 s, on iii's main neither; named here and in the log
const left = (process.env.LEFT_OUT ?? '').split(' ').filter(Boolean)
if (left.length) console.log('LEFT OUT BY NAME', left.join(' '))
const mine = all.filter((id) => !left.includes(id)).filter((_, i) => i % Number(of) === Number(part))
const views = ['light', 'dark'].flatMap((t) => [['desktop', 1100], ['phone', 390]].map(([n, w]) => [t, n, w]))
const jobs = mine.flatMap((id) => views.map((v) => [id, ...v])); console.log('STORIES', all.length, 'here', mine.length, 'pictures', jobs.length)
const browser = await chromium.launch(); let same = 0, broken = 0; const differ = [], shaky = []
const shoot = async (page, port, id, theme, css) => {
  await page.goto(`http://127.0.0.1:${port}/iframe.html?id=${id}&viewMode=story&globals=theme:${theme}`)
  await page.waitForFunction(() => document.body.classList.contains('sb-show-main') || document.body.classList.contains('sb-show-errordisplay'), null, { timeout: 15000 })
  if (css) await page.addStyleTag({ content: css })
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {}); await page.waitForTimeout(250)
  return page.screenshot({ animations: 'disabled', caret: 'hide', fullPage: true })
}
const css = process.env.STYLE ? readFileSync(process.env.STYLE, 'utf8') : '', styled = new RegExp(process.env.STYLED || '$^')
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let job; (job = jobs.shift()); ) {
    const [id, theme, name, width] = job; let side = ''
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: theme, reducedMotion: 'reduce' })
    try {
      const page = await context.newPage(); await page.clock.setFixedTime(new Date('2026-12-30T12:00:00Z'))
      side = 'before'; const x = await shoot(page, 7001, id, theme); side = 'after'; const y = await shoot(page, 7002, id, theme), key = `${id}--${theme}-${name}`
      if (x.equals(y)) same++
      else {
        const x2 = await shoot(page, 7001, id, theme), y2 = await shoot(page, 7002, id, theme)
        if (x2.equals(y2) || x.equals(y2) || x2.equals(y)) same++
        else { (x.equals(x2) && y.equals(y2) ? differ : shaky).push(key); writeFileSync(`${out}/${key}-1before.png`, x2); writeFileSync(`${out}/${key}-2after.png`, y2) }
      }
      if (css && styled.test(id)) writeFileSync(`${out}/styled-${key}.png`, await shoot(page, 7002, id, theme, css))
    } catch (e) { broken++; console.log('NOT TAKEN', side, id, theme, name, e.message.split('\n')[0]) }
    await context.close()
  }
}))
await browser.close(); for (const s of servers) s.close()
console.log('SAME', same, 'DIFFERENT', differ.length, 'SHAKY', shaky.length, 'NOT TAKEN', broken)
for (const k of differ.sort()) console.log('DIFFERENT', k); for (const k of shaky.sort()) console.log('SHAKY', k)
process.exit(same < 20 ? 1 : 0)
