// workers.mjs OUT: the Workers page on its made-up engine: project, every worker of the list, each of its tabs, both themes, two widths
import { execSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const out = process.argv[2]; mkdirSync(out, { recursive: true }); const C = '--config e2e/workers-harness/vite.config.ts'
execSync(`pnpm exec vite build ${C}`, { stdio: 'ignore' })
const server = spawn('pnpm', ['exec', 'vite', 'preview', ...C.split(' ')], { stdio: 'ignore', detached: true })
const url = 'http://127.0.0.1:4180/e2e/workers-harness/index.html'
for (let i = 0; i < 60; i++) { if (await fetch(url).then((r) => r.ok, () => false)) break; await new Promise((r) => setTimeout(r, 500)) }
const browser = await chromium.launch(); let bad = 0, shots = 0
await Promise.all(['light', 'dark'].flatMap((theme) => [['desktop', 1280], ['phone', 390]].map(async ([name, width]) => {
  const page = await browser.newPage({ viewport: { width, height: 1400 }, colorScheme: theme, reducedMotion: 'reduce' })
  page.on('pageerror', (e) => { bad++; console.log('PAGE ERROR', theme, name, e.message) })
  await page.clock.setFixedTime(new Date('2026-12-29T12:00:00Z'))
  const css = process.env.STYLE ? readFileSync(process.env.STYLE, 'utf8') : ''
  const shot = async (what) => { if (css) await page.addStyleTag({ content: css }); await page.waitForTimeout(700); await page.screenshot({ path: `${out}/${theme}-${name}-${what.replace(/\W+/g, '-')}.png`, animations: 'disabled', caret: 'hide' }); shots++ }
  const go = async () => { await page.goto(`${url}?theme=${theme}`); await page.locator('.wk-surface').first().waitFor({ timeout: 20000 }); await page.waitForTimeout(1200) }
  await go(); await shot('start')
  const rows = await page.locator('.wk-sidebar [data-list-item]').count(); console.log(theme, name, 'rows', rows)
  for (let i = 0; i < Math.min(rows, 6); i++) {
    await go(); await page.locator('.wk-sidebar [data-list-item]').nth(i).click({ timeout: 5000 }).catch((e) => console.log('no click', theme, name, i, e.message.split('\n')[0])); await shot(`row${i}`)
    const tabs = await page.getByRole('tab').count()
    for (let t = 1; t < tabs; t++) { await page.getByRole('tab').nth(t).click({ timeout: 5000 }).catch(() => {}); await shot(`row${i}-tab${t}`) }
  }
})))
await browser.close(); process.kill(-server.pid); console.log('SHOTS', shots); process.exit(bad || shots < 8 ? 1 : 0)
