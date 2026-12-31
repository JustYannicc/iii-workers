// Settings that follow the person, in real browsers on one engine: an agent's change arrives live with its note, Undo, and the question asked once.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const U = 'http://127.0.0.1:27633/', OUT = process.argv[2]
mkdirSync(OUT, { recursive: true })
const call = (f, d) => JSON.parse(execFileSync(process.env.III, ['call', '--engine', 'ws://127.0.0.1:27630', f, '--json', JSON.stringify(d)], { encoding: 'utf8', timeout: 30000 }) || 'null')
const failed = [], noise = new Set()
const is = (what, yes, seen) => { if (yes) console.log('ok    ', what); else { failed.push(what); console.log('FAILED', what, JSON.stringify(seen)) } }
// The released ADE worker doesn't have these entries yet: as personal.rs registers them, from the page's own list.
const BY = 'console-settings-by-agent', THEME = 'console-interface-theme', OPACITY = 'console-menu-opacity'
for (const one of JSON.parse(readFileSync('src/lib/personal/settings.json', 'utf8')).settings)
  call('configuration::ensure', { id: one.id, name: one.name, description: one.description, initial_value: null, metadata: { iii_console: 'personal' },
    schema: one.values ? { enum: [...one.values, null], default: null } : { type: ['integer', 'null'], minimum: one.from, maximum: one.to, default: null } })
call('configuration::ensure', { id: BY, name: 'Settings changed by agents', description: 'Kept by the ADE.', initial_value: null, metadata: { iii_console: 'personal-by-agent' }, schema: { type: ['array', 'null'], default: null } })
const set = (id, value) => call('configuration::set', { id, value })
const get = (id) => call('configuration::get', { id, raw: true }).value ?? null
const { session_id } = call('session::create', { title: 'It is too bright in here', kind: 'user', metadata: { cwd: '/work/garden', working_dir: '/work/garden' } })
call('session::append', { session_id, message: { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: 'Make iii dark, please, and let the menus shine through a little.' }] } })

const browser = await chromium.launch()
const open = async (size, before = {}, phone = false) => {
  const context = await browser.newContext({ viewport: size, colorScheme: 'light', isMobile: phone, hasTouch: phone })
  await context.addInitScript((keys) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); for (const [key, value] of Object.entries(keys)) localStorage.setItem(key, value) } }, before)
  const page = await context.newPage()
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160)))
  await page.goto(U, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /^open It is too bright/ }).first().waitFor({ timeout: 180000 }).catch((e) => { if (!phone) throw e })
  await page.waitForTimeout(2500)
  return page
}
const theme = (page) => page.evaluate(() => document.documentElement.dataset.theme)
const becomes = (page, want) => page.waitForFunction((w) => document.documentElement.dataset.theme === w, want, { timeout: 20000 }).then(() => true, () => false)
const byAgent = (page) => page.getByRole('region', { name: 'Settings changed by an agent' })
const differ = (page) => page.getByRole('region', { name: 'Settings of this browser' })
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` })
try {
  const one = await open({ width: 1280, height: 800 })
  await one.getByRole('button', { name: /^open It is too bright/ }).first().click(); await one.waitForTimeout(1200)
  is('light at first, as the device is', (await theme(one)) === 'light')
  is('no note at first', (await byAgent(one).count()) === 0 && (await differ(one).count()) === 0)
  // What the ADE worker writes for an agent (settings.rs): what can be undone first, then the values.
  set(BY, [{ id: THEME, was: null, now: 'dark', session_id }, { id: OPACITY, was: null, now: 80, session_id }]); set(THEME, 'dark'); set(OPACITY, 80)
  is('an agent makes it dark: the open page follows without a reload', await becomes(one, 'dark'))
  await byAgent(one).waitFor({ timeout: 20000 }); await byAgent(one).getByText('80 %').waitFor({ timeout: 20000 })
  const words = await byAgent(one).innerText()
  is('the note says what and in which chat', /Interface theme: Dark/.test(words) && /Menu opacity: 80 %/.test(words) && /It is too bright in here/.test(words), words)
  await one.waitForTimeout(500); await shot(one, 'by-agent')
  const small = await open({ width: 412, height: 915 }, {}, true)
  is('the phone is dark, too', await becomes(small, 'dark')); await byAgent(small).waitFor({ timeout: 20000 }); await shot(small, 'by-agent-phone')
  await one.reload(); await byAgent(one).waitFor({ timeout: 60000 }); is('the note is there after a reload', true)
  await one.getByRole('button', { name: 'Undo Interface theme' }).click()
  is('Undo: light again here', await becomes(one, 'light')); is('and on the phone', await becomes(small, 'light'))
  await one.waitForTimeout(1500); is('nothing is chosen any more', get(THEME) === null, get(THEME))
  is('the other change still stands', get(OPACITY) === 80 && /Menu opacity/.test(await byAgent(one).innerText()))
  await byAgent(one).getByRole('button', { name: 'Keep' }).click(); await one.waitForTimeout(1500)
  is('Keep: the note goes, the value stays', (await byAgent(one).count()) === 0 && get(OPACITY) === 80 && (get(BY) ?? []).length === 0, get(BY))
  await small.waitForTimeout(1000); is('and goes on the phone', (await byAgent(small).count()) === 0)
  // A browser from before: it had its own theme and opacity.
  set(THEME, 'light')
  const old = await open({ width: 1280, height: 800 }, { 'iii-theme': 'dark', 'iii-appearance': JSON.stringify({ menuOpacity: 60 }) })
  await differ(old).waitFor({ timeout: 30000 }); is('an older browser follows the others first', (await theme(old)) === 'light')
  console.log('       asks:', (await differ(old).innerText()).replaceAll('\n', ' | ')); await shot(old, 'asks-once')
  await differ(old).getByRole('button', { name: 'Use everywhere' }).click()
  is('Use everywhere: dark here', await becomes(old, 'dark')); is('and in the other browser', await becomes(one, 'dark'))
  await old.reload(); await old.waitForTimeout(5000); is('asked only once', (await differ(old).count()) === 0)
  is('dark from the first look after a reload', (await theme(old)) === 'dark')
} catch (e) { failed.push(String(e.message).slice(0, 400)); let n = 0; for (const c of browser.contexts()) for (const p of c.pages()) await shot(p, `stopped-here-${n++}`).catch(() => {}) }
console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
