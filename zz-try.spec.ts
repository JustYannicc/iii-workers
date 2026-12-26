import { mkdirSync } from 'node:fs'
import { type Browser, expect, type Page } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
import { test } from './harness-stack'

// Snooze, groups and notices with the real workers: session-manager keeps
// them, the harness decides, the console shows. Made up are only the model,
// approval-gate and the function that brings a notice to a phone.
test.use({ scenario: 'streamed-text' })
test.setTimeout(1_140_000)

const PICS = process.env.TRY_PICS as string
type Meta = { status?: string; status_reason?: string; metadata?: Record<string, unknown> }
type Phoned = { op: string; id: string; revision: number; kind: string; session_id: string; items?: { id: string }[] }

/** Stands where the browser's own notification centre would be, and counts sounds. */
const record = () => {
  if (location.href === 'about:blank') return
  const w = window as unknown as Record<string, unknown> & { __system: { title: string; body: string | null; it: { up: boolean; tag?: string } }[] }
  w.__sounds = 0
  w.__system = []
  let last = 0
  const start = AudioScheduledSourceNode.prototype.start
  AudioScheduledSourceNode.prototype.start = function (this: AudioScheduledSourceNode, ...a: []) {
    if (Date.now() - last > 400) w.__sounds = (w.__sounds as number) + 1
    last = Date.now()
    return start.apply(this, a)
  }
}

test('snooze, groups and notices with the real workers', async ({ browser, stack }) => {
  mkdirSync(PICS, { recursive: true })
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const call = async <T = Record<string, unknown>>(id: string, payload: Record<string, unknown>) => (await stack.invoke(id, payload)) as T
  const refused = async (id: string, payload: Record<string, unknown>) => {
    try {
      return { answered: await stack.invoke(id, payload) }
    } catch (error) {
      return { error: `${(error as { code?: string }).code ?? ''} ${(error as Error).message ?? JSON.stringify(error)}`.slice(0, 200) }
    }
  }
  const until = async <T>(what: string, read: () => Promise<T | undefined | false | null>, ms = 30_000): Promise<T> => {
    const end = Date.now() + ms
    let got: unknown
    while (Date.now() < end) {
      got = await read()
      if (got) return got as T
      await pause(500)
    }
    throw new Error(`never: ${what} (${JSON.stringify(got)})`)
  }

  // ── What is made up ──
  const worker = registerWorker(stack.ready.engine_url)
  const held = new Map<string, Record<string, unknown>>()
  const key = (r: Record<string, unknown>) => `${r.session_id}/${r.function_call_id}`
  worker.registerFunction('approval::list-pending', async () => ({ pending: [...held.values()] }))
  worker.registerFunction('approval::on-pending-created', async (event: unknown) => event)
  worker.registerFunction('approval::on-pending-resolved', async (event: unknown) => event)
  const phoned: (Phoned & { at: number })[] = []
  let answer = 'sent'
  worker.registerFunction('try-phone::notice', async (payload: unknown) => {
    phoned.push({ ...(payload as Phoned), at: Date.now() })
    return { result: answer }
  })
  let calls = 0
  const hold = async (session_id: string) => {
    calls += 1
    const entry = { session_id, function_call_id: `call_${calls}`, function_id: 'shop::refund', pending_at: Date.now() }
    held.set(key(entry), entry)
    await call('approval::on-pending-created', entry)
    return entry
  }
  const settle = async (entry: Record<string, unknown>) => {
    held.delete(key(entry))
    await call('approval::on-pending-resolved', { ...entry, decision: 'allow' })
  }

  // ── The chats ──
  const { id: model, provider } = stack.ready.model
  const send = (session_id: string, message: string) => call('harness::send', { session_id, message, model, provider, options: { functions: { allow: [] } } })
  const meta = async (session_id: string) => (await call<{ meta: Meta }>('session::get', { session_id })).meta
  const over = (session_id: string, status = 'done') => until(`${session_id} is ${status}`, async () => (await meta(session_id)).status === status, 60_000)
  const TITLES = { garden: 'Plan the garden', tax: 'Check the tax form', train: 'Book the train', photos: 'Sort the photos', recipe: 'Shorten the recipe' }
  const ids = {} as Record<keyof typeof TITLES, string>
  for (const [name, title] of Object.entries(TITLES) as [keyof typeof TITLES, string][]) {
    ids[name] = `try-${name}`
    await call('session::ensure', { session_id: ids[name], title, metadata: { surface: 'console', title_manual: true, model: `${provider}::${model}` } })
    await send(ids[name], `Help me: ${title.toLowerCase()}`)
    await over(ids[name])
    await pause(300)
  }

  // ── The devices ──
  const problems: string[] = []
  const device = async (b: Browser, name: string, options = {}) => {
    const context = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', ...options })
    await context.addInitScript(record)
    const p = await context.newPage()
    p.setDefaultTimeout(12_000)
    p.on('pageerror', (e) => problems.push(`${name}: ${e.message.slice(0, 200)}`))
    await p.goto(stack.consoleUrl)
    await expect(p.getByLabel('message composer').first()).toBeVisible({ timeout: 60_000 })
    await p.waitForTimeout(2_000)
    return p
  }
  const one = await device(browser, 'one')
  const two = await device(browser, 'two')
  const row = (p: Page, name: keyof typeof TITLES) => p.locator(`[data-conversation-id="${ids[name]}"]`).first()
  const list = async (p: Page) => p.locator('.conversation-group-header, [data-chat-group], [data-conversation-id]').evaluateAll((els) => els.map((e) => (e.matches('[data-conversation-id]') ? '  ' : '# ') + (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 44)))
  const toasts = async (p: Page) => p.getByRole('dialog', { includeHidden: true }).or(p.getByRole('alertdialog', { includeHidden: true })).filter({ hasText: /Approval needed|Input needed|A chat needs you|Usage limit reached|Chat failed|[Cc]hats? completed/ }).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))
  const sounds = (p: Page) => p.evaluate(() => (window as unknown as { __sounds: number }).__sounds)
  /** A click that touches nothing: this device is in use now. */
  const use = async (p: Page) => { await p.mouse.move(700, 300); await p.mouse.click(700, 300); await p.waitForTimeout(700) }
  // The list may move a row away from under the mouse: then go after it.
  const more = async (p: Page, name: keyof typeof TITLES) => {
    await expect(async () => {
      await row(p, name).hover({ timeout: 2_000 })
      await p.getByRole('button', { name: `more actions for ${TITLES[name]}` }).click({ timeout: 1_500 })
    }).toPass({ timeout: 15_000 })
    await p.waitForTimeout(400)
  }
  const shot = (p: Page, name: string) => p.screenshot({ path: `${PICS}/${name}.png` })

  const failed: string[] = []
  // Each stands on its own, so that one run shows everything that is wrong.
  let gone = false
  const step = async (name: string, run: () => Promise<unknown>) => {
    if (gone) return
    const alive = await Promise.race([call('session::list', { limit: 1 }).then(() => true, () => false), pause(15_000).then(() => false)])
    if (!alive) {
      gone = true
      failed.push(`the engine is gone before: ${name}`)
      say('ENGINE GONE before', name)
      return
    }
    try {
      say('OK', name, (await run()) ?? '')
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await shot(one, `failed-${name.replace(/\W+/g, '-').slice(0, 40)}`).catch(() => undefined)
      for (const p of [one, two]) await p.keyboard.press('Escape').catch(() => undefined)
    }
    for (const entry of [...held.values()]) await settle(entry).catch(() => undefined)
    await pause(1_500)
  }

  say('list at first', await list(one))

  await step('1. Snoozed from the row, on both devices, kept by the worker', async () => {
    await row(one, 'garden').hover()
    await one.getByRole('button', { name: `snooze ${TITLES.garden}` }).click()
    await one.waitForTimeout(500)
    await shot(one, '1-snooze-times')
    await one.getByRole('menuitem', { name: /In 1 hour/ }).click()
    const { snoozed } = (await until('the worker keeps it', async () => { const m = await meta(ids.garden); return m.metadata?.snoozed ? m : undefined })).metadata as { snoozed: { at: number; until: number } }
    expect(Math.round((snoozed.until - snoozed.at) / 60_000)).toBe(60)
    await expect(row(two, 'garden')).toHaveCount(0)
    const only = await call<{ sessions: { session_id: string }[] }>('session::list', { snoozed: 'only' })
    const without = await call<{ sessions: { session_id: string }[] }>('session::list', { snoozed: 'exclude' })
    expect(only.sessions.map((s) => s.session_id)).toEqual([ids.garden])
    expect(without.sessions.some((s) => s.session_id === ids.garden)).toBe(false)
    await two.getByRole('button', { name: /^Snoozed/ }).first().click()
    await two.waitForTimeout(500)
    await shot(two, '2-snoozed-on-another-device')
    return await list(two)
  })
  await step('2. Undo', async () => {
    await one.getByRole('button', { name: 'Undo' }).click()
    await until('it is awake', async () => !(await meta(ids.garden)).metadata?.snoozed)
    await expect(row(one, 'garden')).toBeVisible()
  })
  await step('3. It wakes by itself', async () => {
    await call('session::snooze', { session_id: ids.train, until: Date.now() + 8_000 })
    await expect(row(one, 'train')).toHaveCount(0)
    await expect(row(one, 'train')).toContainText('Woke', { timeout: 20_000 })
  })
  await step('4. What the worker refuses', async () => {
    const past = await refused('session::snooze', { session_id: ids.train, until: Date.now() - 1_000 })
    const direct = await refused('session::patch-meta', { session_id: ids.train, set: { snoozed: { at: 1 } } })
    expect(past.error).toBeTruthy()
    expect(direct.error).toBeTruthy()
    return { past, direct }
  })
  await step('5. Asleep, and an approval waits: back at once, one device rings', async () => {
    await use(one)
    await call('session::snooze', { session_id: ids.tax })
    await expect(row(one, 'tax')).toHaveCount(0)
    const before = [await sounds(one), await sounds(two)]
    const entry = await hold(ids.tax)
    await until('the harness ends the snooze', async () => !(await meta(ids.tax)).metadata?.snoozed)
    await expect(row(one, 'tax')).toContainText('Approval')
    await until('the toast', async () => (await toasts(one)).length > 0)
    await one.waitForTimeout(800)
    await shot(one, '3-needs-you')
    const got = { one: await toasts(one), two: await toasts(two), sounds: [(await sounds(one)) - before[0], (await sounds(two)) - before[1]] }
    say('ring', got)
    // In the console it says what it wants, and in which chat.
    expect(got.one.join()).toContain('Approval needed')
    expect(got.one.join()).toContain(TITLES.tax)
    // Without a phone, what needs the person is on every console, and one of them makes the sound: both were in use within the last minute.
    expect(got.two.join()).toContain('Approval needed')
    expect(got.sounds[0] + got.sounds[1]).toBe(1)
    await settle(entry)
    await until('the toast goes', async () => (await toasts(one)).length === 0)
    return got
  })
  await step('6. A click on the toast opens the chat', async () => {
    await use(one)
    await hold(ids.photos)
    await one.getByRole('button', { name: 'Open chat', includeHidden: true }).first().click({ timeout: 20_000 })
    await expect(one.locator(`[data-chat-session-id="${ids.photos}"]`).first()).toBeAttached()
    await until('it is gone', async () => (await toasts(one)).length === 0)
  })
  await step('7. On screen here: nothing rings anywhere', async () => {
    await use(one)
    const before = [await sounds(one), await sounds(two)]
    await hold(ids.photos)
    await expect(row(one, 'photos')).toContainText('Approval')
    await one.waitForTimeout(5_000)
    const got = { one: await toasts(one), two: await toasts(two), sounds: [(await sounds(one)) - before[0], (await sounds(two)) - before[1]] }
    expect(got).toEqual({ one: [], two: [], sounds: [0, 0] })
  })
  await step('8. Working, then done', async () => {
    await one.getByRole('button', { name: 'Chat view options' }).click()
    await one.getByText('Working section').click()
    for (let i = 0; i < 2; i++) await one.keyboard.press('Escape')
    await use(one)
    await send(ids.recipe, 'please slow, and shorter')
    await expect(one.getByRole('button', { name: /^Working/ })).toBeVisible()
    await one.getByRole('button', { name: /^Working/ }).click()
    await one.waitForTimeout(600)
    await shot(one, '4-working')
    const during = await list(one)
    await until('Chat completed', async () => (await toasts(one)).some((t) => t.includes('Chat completed')), 40_000)
    await shot(one, '5-done')
    return during
  })
  await step('9. Asleep and done: nothing', async () => {
    await one.waitForTimeout(6_000)
    await use(one)
    await call('session::snooze', { session_id: ids.recipe })
    await send(ids.recipe, 'please slow, once more')
    await over(ids.recipe, 'working')
    await over(ids.recipe)
    await one.waitForTimeout(7_000)
    expect(await toasts(one)).toEqual([])
    expect((await meta(ids.recipe)).metadata?.snoozed).toBeTruthy()
  })
  await step('10. Asleep and failed: back, with a notice', async () => {
    await use(one)
    await send(ids.recipe, 'please fail')
    await over(ids.recipe, 'error')
    await until('the harness ends the snooze', async () => !(await meta(ids.recipe)).metadata?.snoozed)
    await until('Chat failed', async () => (await toasts(one)).some((t) => t.includes('Chat failed')))
    await expect(row(one, 'recipe')).toContainText('Failed')
    await shot(one, '6-failed')
    await row(one, 'recipe').click()
    await until('opened, so it goes', async () => (await toasts(one)).length === 0)
  })
  await step('11. A person who writes in it wakes it', async () => {
    await row(one, 'train').click()
    await one.waitForTimeout(1_200)
    await call('session::snooze', { session_id: ids.train })
    await one.waitForTimeout(1_500)
    await shot(one, '7-open-and-asleep')
    await one.getByLabel('message composer').first().click()
    await one.keyboard.type('And back on Sunday?')
    await one.keyboard.press('Enter')
    await until('it is awake', async () => !(await meta(ids.train)).metadata?.snoozed)
    await over(ids.train)
  })
  await step('12. A group, on both devices, with its name changed', async () => {
    await more(one, 'garden')
    await shot(one, '8-row-menu')
    await one.getByRole('menuitem', { name: /Add to group/ }).click()
    await one.getByLabel('Group name').fill('At home')
    await one.getByRole('button', { name: 'Create group' }).click()
    const group = await until('the worker has it', async () => (await call<{ groups: { id: string; name: string; revision: number; session_ids: string[] }[] }>('session::groups::list', {})).groups[0])
    await call('session::groups::assign', { group_id: group.id, session_ids: [ids.photos] })
    await expect(two.locator('[data-chat-group], .conversation-project-header').filter({ hasText: 'At home' }).first()).toBeVisible()
    await one.getByRole('button', { name: /At home/ }).first().hover()
    await one.getByRole('button', { name: 'more actions for group At home' }).click()
    await one.getByRole('menuitem', { name: 'Edit group' }).click()
    const dialog = one.getByRole('dialog').filter({ hasText: 'Edit group' })
    await dialog.getByLabel('Name', { exact: true }).fill('House and garden')
    await dialog.getByLabel('Icon').fill('HG')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(two.getByText('House and garden').first()).toBeVisible()
    await one.waitForTimeout(800)
    await shot(one, '9-group')
    const old = await refused('session::groups::save', { group_id: group.id, name: 'Older', revision: group.revision })
    say('an old revision', old)
    expect(old.error).toContain('conflict')
    const now = (await call<{ groups: { name: string; session_ids: string[] }[] }>('session::groups::list', {})).groups
    expect(now).toHaveLength(1)
    expect(now[0].session_ids.length).toBe(2)
    return { now, list: await list(two) }
  })
  let own: Page | undefined
  await step('13. A chat in its own window, and what it needs while it is there', async () => {
    await more(one, 'tax')
    const [p] = await Promise.all([one.context().waitForEvent('page'), one.getByRole('menuitem', { name: /own window/ }).click()])
    own = p
    await expect(p.getByLabel('message composer').first()).toBeVisible({ timeout: 40_000 })
    await p.waitForTimeout(1_500)
    await shot(p, '10-own-window')
    await p.mouse.click(400, 300)
    await p.waitForTimeout(800)
    const entry = await hold(ids.tax)
    await expect(row(one, 'tax')).toContainText('Approval')
    await p.waitForTimeout(5_000)
    const got = { window: await toasts(p), main: await toasts(one), other: await toasts(two) }
    await settle(entry)
    expect(got.other).toEqual([])
    return got
  })
  await own?.close().catch(() => undefined)

  // ── The phone ──
  await step('14. A phone is offered: the settings say so', async () => {
    const entries = JSON.stringify(await refused('configuration::list', {}))
    const id = /"((?:[\w-]+-)?harness-chat)"/.exec(entries)?.[1] ?? 'harness-chat'
    const value = ((await refused('configuration::get', { id })) as { answered?: { value?: Record<string, unknown> } }).answered?.value ?? {}
    say('entry', id, value, await refused('configuration::set', { id, value: { ...value, notices: { phone_function: 'try-phone::notice', phone: 'off' } } }))
    await until('the harness sees the phone', async () => ((await call<{ notices?: { phone_available?: boolean } }>('harness::chat-settings::get', {})).notices?.phone_available), 40_000)
    await one.goto(`${stack.consoleUrl}/#/configuration`)
    await one.reload()
    await expect(one.getByRole('combobox', { name: 'Phone' })).toBeVisible({ timeout: 30_000 })
    await one.getByRole('combobox', { name: 'Phone' }).click()
    await one.getByRole('option', { name: 'When a chat needs me' }).click()
    await until('it is kept', async () => JSON.stringify(await call('harness::chat-settings::get', {})).includes('needs-you'))
    await one.getByRole('combobox', { name: 'Phone' }).scrollIntoViewIfNeeded()
    await one.waitForTimeout(600)
    await shot(one, '11-settings')
    await one.goto(`${stack.consoleUrl}/#/`)
    await one.waitForTimeout(1_500)
  })
  await step('15. Seen here, but nobody reacts for two minutes: the phone gets it', async () => {
    await use(one)
    const from = phoned.length
    const at = Date.now()
    const entry = await hold(ids.garden)
    await until('the toast', async () => (await toasts(one)).length > 0)
    expect(phoned.length).toBe(from)
    const sent = await until('the phone', async () => phoned[from], 150_000)
    const seconds = Math.round((sent.at - at) / 1000)
    await settle(entry)
    const back = await until('and it is taken back', async () => phoned.slice(from).find((c) => c.op === 'take-back'))
    say('phoned', { seconds, sent, back })
    expect(seconds).toBeGreaterThan(110)
    expect(JSON.stringify(sent)).not.toMatch(/garden the|Plan|shop::refund/)
    expect(sent).toMatchObject({ op: 'send', kind: 'needs-you', session_id: ids.garden })
  })
  await step('16. Everybody closed the console: the phone at once, again after a refusal', async () => {
    await one.goto('about:blank')
    await two.goto('about:blank')
    await pause(2_000)
    const from = phoned.length
    answer = 'refused'
    const at = Date.now()
    const entry = await hold(ids.photos)
    await until('the first call', async () => phoned[from], 20_000)
    const first = Math.round((phoned[from].at - at) / 1000)
    answer = 'sent'
    await until('the second call', async () => phoned[from + 1], 40_000)
    const second = Math.round((phoned[from + 1].at - phoned[from].at) / 1000)
    say('after', { first, second, revisions: phoned.slice(from).map((c) => c.revision) })
    expect(phoned[from + 1].revision).toBe(phoned[from].revision)
    await pause(25_000)
    expect(phoned.length).toBe(from + 2)
    await settle(entry)
    await until('taken back', async () => phoned[from + 2]?.op === 'take-back')
  })
  await step('17. On a phone, in light', async () => {
    const small = await device(browser, 'phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'light' })
    await small.touchscreen.tap(200, 330)
    await call('session::snooze', { session_id: ids.train, until: Date.now() + 3 * 3_600_000 })
    await hold(ids.tax)
    await until('the toast', async () => (await toasts(small)).length > 0)
    await small.waitForTimeout(800)
    await shot(small, '12-phone-toast')
    await small.getByRole('button', { name: /show chats|chats|sidebar/i }).first().click()
    await small.waitForTimeout(1_200)
    await shot(small, '13-phone-list')
    expect(await small.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  })

  say('errors on the pages', [...new Set(problems)].slice(0, 8))
  say('failed steps', failed)
  await worker.shutdown().catch(() => undefined)
  expect(failed).toEqual([])
  say('ALL STEPS DONE')
})
