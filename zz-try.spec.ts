import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, openSession, test } from './harness-stack'

// The pull requests and issues pages against the real `github` worker, with a made-up GitHub behind it.
test.use({ scenario: 'streamed-text', viewport: { width: 1920, height: 1080 } })
test.setTimeout(1_200_000)
const REPO = process.env.TRY_REPO as string
const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string
type Json = Record<string, any>

test('the pull requests page with the real worker', async ({ page, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const dir = mkdtempSync('/tmp/n36-')
  const log = openSync(path.join(PICS, 'github.log'), 'a')
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const gh = path.join(REPO, 'github/tests/fixtures/demo-gh.py')
  const day = path.join(dir, 'day.json')
  writeFileSync(day, '{}')
  execFileSync('python3', [gh, 'auth', 'token'], { env: { ...process.env, GH_TOKEN: day } })
  // The made-up GitHub may be writing it at this moment: then once more.
  const state = (): Json => {
    for (let tries = 0; ; tries += 1)
      try { return JSON.parse(readFileSync(day, 'utf8')) }
      catch (error) { if (tries === 20) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50) }
  }
  const theOne = (from: Json, number: number, repo = 'shop') => from.items.find((i: Json) => i.number === number && i.repo === repo)
  const change = (number: number, more: Json) => { const now = state(); Object.assign(theOne(now, number), more); writeFileSync(day, JSON.stringify(now)) }
  // Not in `calls`, the log of what gh was asked.
  const times = (words: string) => JSON.stringify(state().items).split(words).length - 1
  writeFileSync(path.join(dir, 'github.yaml'), JSON.stringify({ gh_executable: gh, token: day, media: { path: path.join(dir, 'media') } }))
  const worker = spawn(path.join(BIN, 'github'), ['--config', path.join(dir, 'github.yaml'), '--url', stack.ready.engine_url], { cwd: dir, stdio: ['ignore', log, log] })
  const outside = new Set<string>()
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message.slice(0, 300)))
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => { outside.add(new URL(route.request().url()).host); return route.abort() })
  try {
    const call = async (id: string, payload: Json): Promise<Json> => {
      try { return (await stack.invoke(id, payload)) as Json } catch (error) { return { error: String((error as Error).message ?? JSON.stringify(error)) } }
    }
    const keep = async (name: string, id: string, payload: Json) => {
      const at = Date.now(); const got = await call(id, payload)
      writeFileSync(path.join(PICS, `answer-${name}.json`), JSON.stringify(got, null, 1))
      say(name, `${Date.now() - at} ms`, got.error ?? `${JSON.stringify(got).length} bytes`)
      return got
    }
    const failed: string[] = []
    let number = 0
    const step = async (name: string, run: () => Promise<void>) => {
      number += 1
      const file = `${String(number).padStart(2, '0')}-${name.replace(/\W+/g, '-').slice(0, 50)}`
      try { await run(); say('OK', name); await page.screenshot({ path: `${PICS}/${file}.png` }) } catch (error) {
        failed.push(name); say('FAILED', name, String((error as Error).message).slice(0, 700))
        await page.screenshot({ path: `${PICS}/${file}-FAILED.png` }).catch(() => undefined)
        await page.keyboard.press('Escape').catch(() => undefined)
      }
    }
    // The console opens the page an address names and clears the address at once: a reload right after would lose it.
    const open = async (hash: string) => {
      await page.goto(new URL(hash, stack.consoleUrl).href)
      await page.getByRole('heading', { name: hash.endsWith('issues') ? 'Issues' : 'Pull requests', exact: true }).first().waitFor()
    }
    const row = (text: string) => page.locator('[data-item-id]').filter({ hasText: text }).first()
    const search = page.getByPlaceholder('Search, or paste an address')
    const box = () => page.getByPlaceholder(/comment/i).last()
    page.setDefaultTimeout(20_000)

    // An error says what is wrong; "0 sources" doesn't.
    await expect.poll(async () => { const got = await call('github::items::sources', {}); return got.error ?? ((got.sources?.length ?? 0) > 0 ? 'there' : JSON.stringify(got)) }, { timeout: 45_000 }).toBe('there')
    await keep('sources', 'github::items::sources', {})
    const list = await keep('list-pulls', 'github::items::list', { kind: 'pull_request', state: 'open', mine: 'any' })
    await keep('list-issues', 'github::items::list', { kind: 'issue', state: 'open', mine: 'any' })
    const id = (list.items ?? []).find((i: Json) => i.key === '482')?.id ?? 'pull_request:github.com/acme/shop#482'
    const one = await keep('read-482', 'github::items::read', { id })
    await keep('files-482', 'github::items::files', { id, patches: true })
    say('can', (one.can ?? []).map((a: Json) => [a.id ?? a.name, a.function_id, a.blocked?.why]))
    await page.waitForTimeout(6_000)
    await openSession(page, stack)
    const completed = stack.waitForTurnCompleted()
    await stack.send()
    say('turn', await completed)

    await step('The list has the rows of the worker', async () => {
      await open('#/pull-requests')
      await row('Retry warehouse-api with backoff').waitFor({ timeout: 60_000 })
      say('rows', await page.locator('[data-item-id]').count(), 'of', (list.items ?? []).length)
    })
    await step('A search the service carries out', async () => {
      await search.fill('footer'); await page.waitForTimeout(2_500)
      await row('Invoice footer for 2027').waitFor(); await expect(row('Retry warehouse-api')).toHaveCount(0)
    })
    await step('Everything, once a place is chosen', async () => {
      await search.fill(''); await page.waitForTimeout(1_500)
      await page.getByRole('button', { name: /Filters/ }).click(); await page.waitForTimeout(800)
    })
    await page.keyboard.press('Escape')
    await step('A view is saved on the server and there after a reload', async () => {
      await search.fill('footer'); await page.waitForTimeout(1_500)
      await page.getByRole('button', { name: /^Saved views/ }).click()
      await page.getByRole('menuitem', { name: 'Save this view…' }).click()
      await page.getByRole('dialog').getByRole('textbox').fill('The database'); await page.keyboard.press('Enter')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      const kept = await call('ade::saved-views::list', { kind: 'pull_request' }); say('kept', kept)
      expect(kept.views[0].view.query).toBe('footer')
      await search.fill(''); await page.evaluate(() => localStorage.clear()); await page.reload(); await open('#/pull-requests')
      await row('Retry warehouse-api').waitFor()
      await page.getByRole('button', { name: /^Saved views/ }).click(); await page.getByRole('menuitem', { name: 'The database' }).click()
      await expect(search).toHaveValue('footer'); await row('Invoice footer for 2027').waitFor(); await expect(row('Retry warehouse-api')).toHaveCount(0)
    })
    await step('The view is deleted', async () => {
      await page.getByRole('button', { name: /^Saved views/ }).click(); await page.getByRole('menuitem', { name: /^Delete/ }).click()
      await expect.poll(async () => (await call('ade::saved-views::list', { kind: 'pull_request' })).views?.length).toBe(0)
      await search.fill('')
    })
    await step('One pull request, whole', async () => {
      await row('Retry warehouse-api').click(); await page.getByText('What changes').first().waitFor(); await page.waitForTimeout(1_500)
    })
    await step('The talk, further down', async () => {
      const area = page.locator('[data-item-scroll]').last(); await area.evaluate((e) => { e.scrollTop = e.scrollHeight }); await page.waitForTimeout(800)
      await page.getByText('2.4 waits for this, #481 and #470.').first().waitFor()
    })
    await step('A comment goes out once', async () => {
      await page.getByRole('button', { name: /comment or review/i }).click(); await box().fill('Tried by hand, it holds.'); await page.keyboard.press('ControlOrMeta+Enter')
      await expect.poll(() => times('Tried by hand, it holds.'), { timeout: 30_000 }).toBeGreaterThan(0); await page.waitForTimeout(4_000)
      expect(times('Tried by hand, it holds.')).toBe(1); expect(await page.getByText('Tried by hand, it holds.').count()).toBe(1)
    })
    await step('The first click on the main button does nothing', async () => {
      const main = page.getByRole('button', { name: /^(Auto-merge|Squash and merge|Merge|Rebase and merge)/ }).first(); say('main button', await main.getAttribute('aria-label'), await main.getAttribute('aria-description'))
      const before = JSON.stringify(theOne(state(), 482)); if (!(await main.getAttribute('aria-disabled'))) { await main.click(); await page.getByRole('button', { name: / into .*\?$/ }).waitFor() }
      await page.waitForTimeout(3_500); expect(JSON.stringify(theOne(state(), 482))).toBe(before)
    })
    await step('The menu', async () => { await page.getByRole('button', { name: 'More' }).last().click(); await page.waitForTimeout(500); const all = await page.getByRole('menuitem').allTextContents(); say('menu', all); say('methods', await page.getByRole('menuitemradio').allTextContents()) })
    await step('Closing asks first', async () => {
      await page.getByRole('menuitem', { name: /^Close/ }).click(); const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).last()
      await expect(dialog).toContainText('#482'); await page.waitForTimeout(500); say('asks', (await dialog.innerText()).slice(0, 400))
    })
    await page.keyboard.press('Escape'); expect(theOne(state(), 482).state).toBe('OPEN')
    await step('The code', async () => { await page.getByRole('tab', { name: /Code/ }).click(); await page.locator('[role=tabpanel]:visible').getByText('checkout/src/StockBanner.tsx').first().waitFor(); await page.waitForTimeout(2_000) })
    await step('A tick is kept at the service', async () => {
      const before = theOne(state(), 482).viewed.length; await page.getByRole('checkbox', { name: /viewed/i }).first().click()
      await expect.poll(() => theOne(state(), 482).viewed.length, { timeout: 20_000 }).not.toBe(before); say('viewed', theOne(state(), 482).viewed)
    })
    await step('A comment on a line goes out once, with the review', async () => {
      await page.getByRole('button', { name: 'Comment on a line' }).first().click(); await page.waitForTimeout(600); await page.keyboard.press('Enter')
      await page.getByPlaceholder('Write a comment…').fill('Say it shorter.'); await page.screenshot({ path: `${PICS}/line-comment.png` }); await page.keyboard.press('ControlOrMeta+Enter'); await page.waitForTimeout(600)
      await page.getByRole('button', { name: /Finish review/ }).last().click(); await page.waitForTimeout(500); await page.screenshot({ path: `${PICS}/finish-review.png` }); await page.getByRole('button', { name: /^Send/ }).last().click()
      await expect.poll(() => times('Say it shorter.'), { timeout: 30_000 }).toBeGreaterThan(0); await page.waitForTimeout(4_000)
      expect(times('Say it shorter.')).toBe(1); say('threads', theOne(state(), 482).threads.map((t: Json) => [t.path, t.line, t.comments?.length]))
    })
    await step('New commits wait until they are loaded, and nothing goes to the wrong one', async () => {
      change(482, { sha: 'abcdef1' }); await page.waitForTimeout(500)
      await page.getByRole('button', { name: 'Look again' }).first().click(); await page.getByText(/New commits were pushed/).first().waitFor({ timeout: 30_000 })
    })
    await step('It goes in at GitHub, and the page says so', async () => {
      const now = new Date().toISOString().replace(/\.\d+/, ''); change(482, { state: 'MERGED', mergedAt: now, closedAt: now, mergedBy: 'leo' })
      // The worker doesn't ask GitHub twice in two seconds.
      await page.waitForTimeout(2_500); await page.getByRole('button', { name: 'Look again' }).first().click(); await page.getByText('Merged', { exact: true }).first().waitFor({ timeout: 30_000 })
    })
    await step('A ready one is merged with the second click, with the commit that was seen', async () => {
      // Nothing of this day is ready to go in by itself.
      change(477, { merge_state: 'CLEAN' })
      const now = await keep('list-ready', 'github::items::list', { kind: 'pull_request', state: 'open', mine: 'any', fresh: true })
      const ready = (now.items ?? []).find((i: Json) => i.key === '477'); say('ready', ready?.label, ready?.scope, ready?.merge); expect(ready?.merge?.state).toBe('ready')
      await open('#/pull-requests'); await row(ready.title).click(); const main = page.getByRole('button', { name: /^(Squash and merge|Merge|Rebase and merge)$/ }).first(); await main.click(); await page.waitForTimeout(700); await page.getByRole('button', { name: /^(Merge|Squash|Rebase) [0-9a-f]{7} into .*\?$/ }).click()
      const repo = ready.scope.split('/')[1]; await expect.poll(() => theOne(state(), Number(ready.key), repo).state, { timeout: 30_000 }).toBe('MERGED'); await page.getByText('It is merged.').first().waitFor({ timeout: 30_000 })
    })
    await step('A chat about it: quotes, nothing sent', async () => {
      await open('#/pull-requests'); await search.fill('footer'); await row('Invoice footer for 2027').click(); await page.getByText('The footer had the year typed in.').first().waitFor()
      await page.getByRole('button', { name: 'Start or link a chat' }).click(); await page.waitForTimeout(500); await page.screenshot({ path: `${PICS}/chat-menu.png` })
      say('chat menu', await page.getByRole('menuitem').allTextContents())
      await page.getByRole('menuitem', { name: /Start a chat/ }).click(); await page.locator('[aria-label="message composer"]').first().getByText(/Invoice footer for 2027/).first().waitFor()
      await page.getByRole('button', { name: /Invoice footer for 2027.*Show all of it/s }).first().click(); await page.waitForTimeout(600); await page.screenshot({ path: `${PICS}/chat-quote.png` }); await page.getByLabel('The whole quote').getByText(/The footer had the year typed in/).waitFor(); await page.keyboard.press('Escape')
    })
    await step('The issues', async () => { await open('#/issues'); await row('Checkout shows an error page').click(); await page.getByText('How to see it').first().waitFor(); await page.waitForTimeout(1_500) })
    await step('On a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 }); await page.goto(new URL('#/pull-requests', stack.consoleUrl).href); await page.waitForTimeout(3_000)
      const second = page.getByRole('button', { name: 'show panel 2' }); if (await second.count()) await second.click()
      // An open item takes the list's place here: its number has to be whole.
      const pane = page.locator('[data-item-pane]:visible').last()
      if (await pane.isVisible()) {
        await page.screenshot({ path: `${PICS}/phone-item.png` })
        const cut = await pane.locator('header a, header button, [data-item-number]').evaluateAll((all) => all.filter((e) => /^#\d+$/.test(e.textContent?.trim() ?? '') && e.checkVisibility() && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)); say('cut numbers', cut); expect(cut).toEqual([])
        await pane.getByRole('button', { name: 'Close', exact: true }).first().click()
      }
      await page.locator('[data-item-id]').first().waitFor()
    })
    await step('The worker goes away: the rows stay and it is said', async () => {
      await page.setViewportSize({ width: 1920, height: 1080 }); await open('#/pull-requests'); await page.locator('[data-item-id]').first().waitFor()
      const before = await page.locator('[data-item-id]').count(); worker.kill('SIGTERM'); await page.waitForTimeout(8_000)
      await page.getByRole('button', { name: 'Look again' }).first().click(); await page.waitForTimeout(3_000)
      const left = await page.locator('[data-item-id]').count(); say('rows without the worker', left, 'of', before); expect(left).toBe(before)
      await page.getByText('isn’t running at the moment').first().waitFor()
    })
    writeFileSync(path.join(PICS, 'day-after.json'), JSON.stringify(state(), null, 1))
    say('outside', [...outside], 'page errors', pageErrors)
    say('failed steps', failed)
    expect(failed).toEqual([])
    say('ALL STEPS DONE')
  } finally { worker.kill('SIGTERM') }
})
