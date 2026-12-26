import { mkdirSync } from 'node:fs'
import { registerWorker } from 'iii-browser-sdk'
import { expect, test } from './harness-stack'

test.use({ scenario: 'console-streamed-text', viewport: { width: 1280, height: 860 }, actionTimeout: 30_000 })
test.setTimeout(420_000)

const PICS = process.env.TRY_PICS as string
type Session = { session_id: string }

for (const kind of ['classic', 'rich']) {
  test(`a new chat's first message over a reload, in the ${kind} composer`, async ({ page, stack }) => {
    mkdirSync(PICS, { recursive: true })
    page.on('pageerror', (error) => console.log('TRY PAGE ERROR', String(error.stack ?? error).slice(0, 900)))
    page.on('console', (message) => message.type() === 'error' && console.log('TRY CONSOLE', message.text().slice(0, 400)))
    const picture = (name: string) => page.screenshot({ path: `${PICS}/${kind}-${name}.png` })
    const say = (...words: unknown[]) => console.log('TRY', kind, ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))

    // The stack's scripted router lists no providers, and the console shows no model without one.
    const router = registerWorker(stack.ready.engine_url)
    const { model } = stack.ready
    router.registerFunction('router::provider::list', async () => ({
      providers: [{ id: model.provider, available: true, configured: true, credential_env_var: null, default_model: model.id }],
    }))

    // The page's calls of `hold` never leave it, or never get an answer.
    let hold: { id: string; answer: boolean } | null = null
    let caught = 0
    const waiting = new Set<string>()
    const parse = (message: string | Buffer) => {
      try {
        return JSON.parse(String(message)) as { type?: string; function_id?: string; invocation_id?: string }
      } catch {
        return {}
      }
    }
    await page.routeWebSocket('**/ws', (socket) => {
      const server = socket.connectToServer()
      socket.onMessage((message) => {
        const { type, function_id, invocation_id } = parse(message)
        if (hold && type === 'invokefunction' && function_id === hold.id) {
          caught += 1
          if (!hold.answer) return
          if (invocation_id) waiting.add(invocation_id)
        }
        server.send(message)
      })
      server.onMessage((message) => {
        const { type, invocation_id } = parse(message)
        if (type === 'invocationresult' && invocation_id && waiting.delete(invocation_id)) return
        socket.send(message)
      })
    })

    const sessions = async () => ((await stack.invoke('session::list', {})) as { sessions?: Session[] }).sessions ?? []
    const known = new Set((await sessions()).map((s) => s.session_id))
    const newSession = async () => {
      let id: string | undefined
      await expect
        .poll(async () => (id = (await sessions()).find((s) => !known.has(s.session_id))?.session_id), { timeout: 60_000 })
        .toBeTruthy()
      known.add(id as string)
      return id as string
    }
    /** How often the message is in the session. */
    const times = async (id: string, text: string) =>
      JSON.stringify(await stack.invoke('session::messages', { session_id: id })).split(JSON.stringify(text).slice(1, -1)).length - 1
    const composer = page.getByLabel('message composer')
    const send = page.getByRole('button', { name: 'send message' })
    const begin = async (text: string) => {
      await page.getByRole('button', { name: /^New chat/ }).first().click()
      await expect(composer).toHaveText('')
      await composer.click()
      await composer.pressSequentially(text)
      await page.locator('input[type="file"]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('water the plums\n') })
      await expect(page.getByText('plan.txt').first()).toBeVisible()
      await send.click()
    }

    // A reload shows a new chat; the other one is a notice, and a row in the list.
    const notice = page.locator('[data-background-notice="draft"]')
    const openFromList = (text: string) => page.getByRole('button', { name: new RegExp(`^open .*${text}`) }).first().click()

    await page.goto(stack.consoleUrl)
    await page.evaluate((choice) => localStorage.setItem('iii-composer', choice), kind)
    await page.reload()
    await expect(composer).toBeVisible()
    await page.waitForTimeout(3_000)
    // Without a model nothing can be sent: stop here, not after ten minutes of steps.
    const models = JSON.stringify(await stack.invoke('harness::harnesses::models', { harness: 'iii' }).catch((error: unknown) => ({ error: String((error as { message?: string }).message ?? JSON.stringify(error)) })))
    say('models', models.slice(0, 600))
    for (const wait of [0, 2_000]) {
      await page.waitForTimeout(wait)
      try {
        await expect(page.getByText('No models')).toHaveCount(0, { timeout: 20_000 })
        expect(models).toContain(model.id)
      } catch (error) {
        await picture('0-no-model').catch(() => undefined)
        throw new Error(`a new chat has no model: ${String((error as Error).message).slice(0, 300)}`)
      }
    }

    // 1. A reload while the file uploads.
    hold = { id: 'session::put-attachment', answer: false }
    await begin('Read the plan')
    await expect.poll(() => caught, { timeout: 60_000 }).toBeGreaterThan(0)
    const first = await newSession()
    await picture('1-uploading')
    expect(await times(first, 'Read the plan')).toBe(0)
    hold = null
    await page.reload()
    await expect(notice).toHaveCount(1, { timeout: 30_000 })
    await expect(notice).toContainText('Not sent')
    await picture('2a-notice')
    await notice.getByRole('button', { name: 'Open' }).click()
    await expect(composer).toContainText('Read the plan', { timeout: 30_000 })
    await expect(page.getByText('plan.txt').first()).toBeVisible()
    await picture('2b-back')
    // Twice is as good as once.
    await page.waitForTimeout(3_000)
    await page.reload()
    await openFromList('Read the plan')
    await expect(composer).toContainText('Read the plan', { timeout: 30_000 })
    await expect(page.getByText('plan.txt').first()).toBeVisible()
    await expect(notice).toHaveCount(0)
    expect((await composer.innerText()).split('Read the plan').length - 1).toBe(1)
    await send.click()
    await expect.poll(() => times(first, 'Read the plan'), { timeout: 60_000 }).toBeGreaterThan(0)
    await expect(page.locator('[data-message-role="user"]', { hasText: 'Read the plan' })).toHaveCount(1)
    await picture('3-sent')
    say('OK 1 it came back with its file, and went out once')

    // 2. A reload when the harness has the message and its answer got lost.
    caught = 0
    hold = { id: 'harness::send', answer: true }
    await begin('Water the plums')
    await expect.poll(() => caught, { timeout: 60_000 }).toBeGreaterThan(0)
    const second = await newSession()
    await expect.poll(() => times(second, 'Water the plums'), { timeout: 60_000 }).toBeGreaterThan(0)
    hold = null
    await page.reload()
    // As long as the page may take to ask the harness.
    await page.waitForTimeout(12_000)
    await expect(notice).toHaveCount(0)
    await openFromList('Water the plums')
    await expect(page.locator('[data-message-role="user"]', { hasText: 'Water the plums' })).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(7_000)
    await expect(composer).toHaveText('')
    await expect(page.getByText('It may have arrived')).toHaveCount(0)
    await picture('4-arrived')
    say('OK 2 it had arrived, and did not come back')
  })
}
