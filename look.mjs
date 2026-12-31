// "Add project" in a running console, clicked as a person does, with the real harness and ide worker. Pictures on the way.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const U = 'http://127.0.0.1:27633/', OUT = process.argv[2], CODE = `${process.env.HOME}/code`
mkdirSync(OUT, { recursive: true })
const failed = [], noise = new Set()
const check = async (what, wait) => { try { const r = await wait; if (r === false) throw new Error('no'); console.log('ok    ', what) } catch (e) { failed.push(what); console.log('FAILED', what, String(e.message).split('\n')[0]) } }
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim()
const until = async (what, test, ms = 60000) => { const end = Date.now() + ms; for (;;) { try { if (await test()) return true } catch {} if (Date.now() > end) throw new Error(`waited for ${what}`); await new Promise((r) => setTimeout(r, 300)) } }
const browser = await chromium.launch()
const open = async (size, theme, phone = false) => {
  const context = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.on('pageerror', (e) => failed.push(`page error ${e.message.slice(0, 200)}`))
  page.on('console', (m) => m.type() === 'error' && noise.add(m.text().slice(0, 160)))
  await page.goto(U, { waitUntil: 'domcontentloaded', timeout: 180000 })
  return page
}
const text = (page, t, exact = true) => page.getByText(t, { exact }).first()
const row = (page, t) => page.getByRole('option').filter({ hasText: t }).first()
const shot = async (page, name) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${name}.png` }) }
const sources = async (page) => { await page.keyboard.press('Control+o'); await row(page, 'Local folder').waitFor({ timeout: 90000 }) }
const whole = async (page) => { const cut = await page.getByRole('option').evaluateAll((rows) => rows.flatMap((r) => [...r.querySelectorAll('span')].filter((s) => s.scrollWidth > s.clientWidth + 1 && getComputedStyle(s).overflow === 'hidden').map((s) => s.textContent))); if (cut.length) throw new Error(`cut off: ${cut.join(' | ')}`) }
const wide = { width: 1200, height: 760 }
try {
  const page = await open(wide, 'light')
  await check('the console opens', text(page, 'Add project').waitFor({ timeout: 180000 })); await page.waitForTimeout(3000)
  await text(page, 'Add project').click()
  await check('all five sources', Promise.all(['New project', 'Local folder', 'Git URL', 'GitHub repository', 'GitLab repository'].map((s) => row(page, s).waitFor({ timeout: 60000 }))))
  await page.waitForTimeout(1500); await page.mouse.move(5, 750); await shot(page, '1-sources')
  await check('everything a source says can be read', whole(page))
  await row(page, 'GitHub repository').click()
  await check('the account\'s repositories', row(page, 'acme/harbor').waitFor({ timeout: 30000 }))
  await check('the account can be used', row(page, 'Use your GitHub account').waitFor({ timeout: 30000 }))
  await check('it says where it goes', text(page, 'Goes in ~/code.', false).waitFor({ timeout: 10000 }))
  await check('no field asks for a folder', (await page.getByRole('dialog').locator('input:visible').count()) === 1)
  await check('everything that is said there can be read', whole(page))
  await page.mouse.move(5, 750); await shot(page, '2-github')
  // The GitHub here is made up, so the clone goes git's own way.
  await row(page, 'Use your GitHub account').click()
  await check('the account is off', until('off', async () => (await row(page, 'Use your GitHub account').getAttribute('aria-checked')) === 'false', 8000))
  await row(page, 'octocat/Hello-World').click()
  await check('one press: the repository is in ~/code', until('the clone', () => git(`${CODE}/Hello-World`, 'rev-parse', 'HEAD').length === 40 && existsSync(`${CODE}/Hello-World/README`), 90000))
  await check('its project is in the list', page.getByText('Hello-World', { exact: true }).first().waitFor({ timeout: 30000 }))
  await check('the page has closed', row(page, 'Local folder').waitFor({ state: 'detached', timeout: 10000 })); await shot(page, '3-cloned')
  console.log('       origin:', git(`${CODE}/Hello-World`, 'config', 'remote.origin.url'))
  // The same once more: it is there already.
  await sources(page); await row(page, 'Git URL').click(); await page.keyboard.type('octocat/Hello-World'); await page.keyboard.press('Enter')
  await check('the same again opens what is there', page.getByRole('dialog').waitFor({ state: 'detached', timeout: 30000 })); await page.waitForTimeout(1500)
  await check('and clones nothing', readdirSync(CODE).join() === 'Hello-World')
  // One whose project lies in another folder.
  mkdirSync(`${process.env.HOME}/old`, { recursive: true }); execFileSync('git', ['clone', '-q', 'https://github.com/octocat/Spoon-Knife', `${process.env.HOME}/old/Spoon-Knife`])
  execFileSync(process.env.III, ['call', '--engine', 'ws://127.0.0.1:27630', 'harness::projects::create', '--json', JSON.stringify({ name: 'Cutlery', folders: [`${process.env.HOME}/old/Spoon-Knife`], color: 'teal' })])
  await page.getByText('Cutlery', { exact: true }).first().waitFor({ timeout: 30000 })
  await sources(page); await row(page, 'Git URL').click(); await page.keyboard.type('octocat/Spoon-Knife'); await page.keyboard.press('Enter')
  await check('a project elsewhere has it: open it, or a second copy', Promise.all([row(page, 'Open Cutlery').waitFor({ timeout: 30000 }), row(page, 'Clone a second copy').waitFor({ timeout: 30000 })])); await shot(page, '4-again')
  await row(page, 'Clone a second copy').click({ timeout: 10000 })
  await check('the second copy is in ~/code', until('the second copy', () => existsSync(`${CODE}/Spoon-Knife/README.md`), 90000))
  // A folder of that name with something else in it.
  mkdirSync(`${CODE}/git-consortium`); execFileSync('sh', ['-c', `echo mine > ${CODE}/git-consortium/mine.txt`])
  await sources(page); await row(page, 'Git URL').click(); await page.keyboard.type('https://github.com/octocat/git-consortium'); await page.keyboard.press('Enter')
  await check('a taken name: the next number, without a question', until('the clone beside', () => git(`${CODE}/git-consortium-2`, 'rev-parse', 'HEAD').length === 40, 90000))
  await check('what was there is untouched', readdirSync(`${CODE}/git-consortium`).join() === 'mine.txt')
  // From nothing.
  await sources(page); await row(page, 'New project').click(); await page.keyboard.type('Harbor notes')
  await check('a new one says where it goes', text(page, 'Creates ~/code/harbor-notes', false).waitFor({ timeout: 10000 })); await shot(page, '5-new')
  await page.keyboard.press('Enter')
  await check('a new project has its first commit', until('the new project', () => git(`${CODE}/harbor-notes`, 'log', '--oneline').length > 0))
  await page.goto(`${U}#/configuration`); const set = page.locator('#settings-general-projects-folder')
  await check('Settings has the folder', set.waitFor({ timeout: 60000 })); await set.evaluate((el) => el.scrollIntoView({ block: 'center' })); await shot(page, '6-settings')
  await check('and it says ~/code', until('its value', async () => /code$/.test(await set.locator('input').inputValue()), 8000))
  await page.context().close()
  const dark = await open(wide, 'dark'); await text(dark, 'Add project').waitFor({ timeout: 90000 }); await dark.waitForTimeout(2500); await text(dark, 'Add project').click(); await row(dark, 'GitHub repository').click(); await row(dark, 'acme/harbor').waitFor({ timeout: 30000 }); await dark.mouse.move(5, 750); await shot(dark, '2-github-dark'); await dark.context().close()
  const phone = await open({ width: 390, height: 844 }, 'light', true); await phone.waitForTimeout(4000)
  if (!(await text(phone, 'Add project').isVisible().catch(() => false))) await phone.getByRole('button', { name: /chats|back/i }).first().click({ timeout: 30000 }).catch(() => {})
  await text(phone, 'Add project').click({ timeout: 60000 }); await row(phone, 'GitHub repository').waitFor({ timeout: 60000 }); await shot(phone, '7-phone-sources')
  await row(phone, 'GitHub repository').click(); await row(phone, 'acme/harbor').waitFor({ timeout: 30000 }); await check('on a phone too', row(phone, 'Use your GitHub account').waitFor({ timeout: 10000 })); await check('and all of it can be read there', whole(phone)); await shot(phone, '8-phone-github')
} catch (e) { failed.push(String(e.message).slice(0, 400)); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/stopped-here-${Date.now()}.png` }).catch(() => {}) }
console.log('in ~/code:', readdirSync(CODE).join(', ')); console.log('console errors:', [...noise].join(' | ') || 'none')
console.log(failed.length ? `FAILED:\n${failed.join('\n')}` : 'all as it should be')
await browser.close(); process.exit(failed.length ? 1 : 0)
