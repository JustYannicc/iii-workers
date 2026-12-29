import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { registerWorker } from 'iii-browser-sdk'
import { expect, test } from './harness-stack'

test.use({ scenario: 'streamed-text', actionTimeout: 15_000, viewport: { width: 1280, height: 860 }, colorScheme: 'dark', deviceScaleFactor: 2 })
test.setTimeout(600_000)

const BIN = process.env.TRY_BIN as string
const PICS = process.env.TRY_PICS as string

// Made-up chats. The small model's answers were written by a real one for these very words, and are played back.
const CHATS = {
  fixed: {
    title: 'Export button on an empty list',
    asked: 'The export button does nothing when the list is empty. Can you fix that?',
    replied: 'Fixed. `exportList` returned early on an empty list without telling anybody. The button is now disabled then, with the hint "Nothing to export". I added a test, and all 214 tests pass. The change isn\'t committed yet.',
    answer: '<draft>Please commit this change with a short, clear commit message.</draft>',
    words: 'Please commit this change with a short, clear commit message.',
  },
  phone: {
    title: 'Dark mode for the settings',
    asked: 'Can you add a dark mode to the settings page?',
    replied: 'Done. The settings page follows the system now, and a switch at the top changes it by hand. I have not looked at it on a phone yet.',
    answer: '<draft>Please check the settings page on a phone, too.</draft>',
    words: 'Please check the settings page on a phone, too.',
  },
  classic: {
    title: 'Tests for the parser',
    asked: 'Can you add tests for the parser?',
    replied: 'Done. I added 12 tests for the parser, and all of them pass.',
    answer: '<draft>Please show me what the tests cover.</draft>',
    words: 'Please show me what the tests cover.',
  },
  done: { title: 'Capital of Australia', asked: 'Thanks, that was all!', replied: "You're welcome!", answer: '<draft>-</draft>', words: '' },
  off: { title: 'What cache.ts does', asked: 'What does cache.ts do?', replied: 'It keeps answers of the server for five minutes, so that the same question goes out once.', answer: '<draft>Empty the cache when the project changes.</draft>', words: 'Empty the cache when the project changes.' },
}
type Chat = keyof typeof CHATS

test('the suggested next prompt in a running console', async ({ page, stack, context }) => {
  mkdirSync(PICS, { recursive: true })
  const dir = mkdtempSync('/tmp/n9-')
  const log = openSync(path.join(PICS, 'writing.log'), 'a')
  const say = (...words: unknown[]) => console.log('TRY', ...words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))))
  const { engine_url, model } = stack.ready
  const call = async (id: string, payload: Record<string, unknown>) => {
    try { return (await stack.invoke(id, payload)) as Record<string, unknown> } catch (error) { return { error: String((error as { message?: string }).message ?? JSON.stringify(error)) } }
  }
  const until = async <T>(what: string, read: () => Promise<T | undefined | false>, ms = 60_000): Promise<T> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const got = await read()
      if (got) return got as T
      await page.waitForTimeout(700)
    }
    throw new Error(`never: ${what}`)
  }

  // The stack's scripted router has no such list and no plain completion; the rest of it stays.
  const router = registerWorker(engine_url)
  const asks: { system: string; text: string }[] = []
  router.registerFunction('router::provider::list', async () => ({
    providers: [{ id: model.provider, available: true, configured: true, credential_env_var: null, default_model: model.id }],
  }))
  router.registerFunction('router::complete', async (payload: unknown) => {
    const { system_prompt, messages } = payload as { system_prompt: string; messages: { content: { text: string }[] }[] }
    const text = messages[0].content[0].text
    asks.push({ system: system_prompt, text })
    const chat = Object.values(CHATS).find(({ asked }) => text.includes(asked))
    return {
      message: { role: 'assistant', content: [{ type: 'text', text: chat?.answer ?? '<draft>-</draft>' }], stop_reason: 'end', model: model.id, provider: model.provider, timestamp: Date.now() },
      usage: { input: 300, output: 12 },
    }
  })
  const writing = spawn(path.join(BIN, 'writing'), ['--url', engine_url], { cwd: dir, stdio: ['ignore', log, log] })

  const failed: string[] = []
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      say('OK', name)
    } catch (error) {
      failed.push(name)
      say('FAILED', name, String((error as Error).message).slice(0, 900))
      await page.screenshot({ path: `${PICS}/failed-${name[0]}.png` }).catch(() => undefined)
    }
  }
  const make = async (chat: Chat) => {
    const session_id = `console-try-${chat}`
    const { title, asked, replied } = CHATS[chat]
    const at = Date.now()
    say('ensure', await call('session::ensure', { session_id, title, kind: 'user', metadata: { surface: 'console', model: `${model.provider}::${model.id}`, title_manual: true } }))
    say('asked', await call('session::append', { session_id, message: { role: 'user', content: [{ type: 'text', text: asked }], timestamp: at - 40_000 } }))
    say('replied', await call('session::append', { session_id, message: { role: 'assistant', content: [{ type: 'text', text: replied }], stop_reason: 'end', model: model.id, provider: model.provider, timestamp: at - 5_000, error_message: null, usage: null } }))
    return session_id
  }
  const composerOf = (on: Page) => on.getByLabel('message composer')
  const hintOf = (on: Page) => on.locator('[data-next-prompt]')
  const open = async (on: Page, chat: Chat, composer: 'rich' | 'classic' = 'rich') => {
    await on.addInitScript((choice) => localStorage.setItem('iii-composer', choice), composer)
    await on.goto(stack.consoleUrl)
    await expect(on.locator('[data-chat-session-id]')).toHaveCount(1, { timeout: 60_000 })
    await on.getByRole('button', { name: `open ${CHATS[chat].title}`, exact: true }).getByText(CHATS[chat].title, { exact: true }).click({ position: { x: 4, y: 4 } })
    await expect(on.locator(`[data-chat-session-id="console-try-${chat}"]`)).toHaveAttribute('data-chat-session-hydrated', 'true', { timeout: 30_000 })
  }

  try {
    await until('writing knows the kind of text', async () => {
      const got = JSON.stringify(await call('writing::kinds', {}))
      return got.includes('next-prompt') && got
    }).then((got) => say('kinds', got.slice(0, 600)))
    for (const chat of Object.keys(CHATS) as Chat[]) await make(chat)

    await step('1. After a reply it stands in the empty box, and nothing is sent.', async () => {
      await open(page, 'fixed')
      await expect(hintOf(page)).toContainText(CHATS.fixed.words, { timeout: 30_000 })
      await page.mouse.move(640, 300)
      await page.waitForTimeout(700)
      await page.screenshot({ path: `${PICS}/1-suggested.png` })
      await expect(page.locator('[data-message-role="user"]')).toHaveCount(1)
    })
    await step('2. The model got the end of the chat and our rules, once.', async () => {
      say('asked', asks)
      expect(asks).toHaveLength(1)
      expect(asks[0].text).toContain(`USER:\n${CHATS.fixed.asked}`)
      expect(asks[0].text).toContain('ASSISTANT:\nFixed.')
      expect(asks[0].system).toContain('Never claim something the person has not said or done')
    })
    await step('3. A second page shows the same one without asking again.', async () => {
      const second = await context.newPage()
      await open(second, 'fixed', 'classic')
      await expect(hintOf(second)).toContainText(CHATS.fixed.words, { timeout: 30_000 })
      await second.screenshot({ path: `${PICS}/3-old-composer.png` })
      expect(asks).toHaveLength(1)
      await second.close()
    })
    await step('4. Tab takes it as text; still nothing is sent.', async () => {
      await composerOf(page).click()
      await page.keyboard.press('Tab')
      await expect(composerOf(page)).toHaveText(CHATS.fixed.words)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${PICS}/4-taken.png` })
      await expect(page.locator('[data-message-role="user"]')).toHaveCount(1)
    })
    for (const [chat, composer] of [['phone', 'rich'], ['classic', 'classic']] as const) {
      await step(`5. On a phone, the space bar takes it (${composer} box).`, async () => {
        const words = CHATS[chat].words
        const phone = await (await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage()
        phone.setDefaultTimeout(15_000)
        const keys = await phone.context().newCDPSession(phone)
        // As a touch keyboard writes: text goes in, and no key is pressed.
        const type = (text: string) => keys.send('Input.insertText', { text })
        const written = () => composerOf(phone).evaluate((box) => ('value' in box ? String(box.value) : (box.textContent ?? '')).replaceAll('\u00a0', ' '))
        try {
          await phone.addInitScript((choice) => localStorage.setItem('iii-composer', choice), composer)
          await phone.goto(`${stack.consoleUrl}`)
          await expect(composerOf(phone)).toBeVisible({ timeout: 60_000 })
          const row = phone.getByRole('button', { name: `open ${CHATS[chat].title}`, exact: true })
          if (!(await row.isVisible())) await phone.getByRole('button', { name: 'show chats' }).first().tap()
          await row.getByText(CHATS[chat].title, { exact: true }).tap()
          await expect(hintOf(phone)).toContainText(words, { timeout: 30_000 })
          await expect(hintOf(phone).getByText('Space', { exact: true })).toBeVisible()
          await phone.waitForTimeout(700)
          await phone.screenshot({ path: `${PICS}/5-${composer}.png` })
          await composerOf(phone).tap()
          await type(' ')
          await expect.poll(written).toBe(words)
          await phone.waitForTimeout(400)
          await phone.screenshot({ path: `${PICS}/5-${composer}-taken.png` })
          // The caret stands at the end, and the next space is a space.
          await type(' ')
          await type('Now')
          await expect.poll(written).toBe(`${words} Now`)
          await expect(phone.locator('[data-message-role="user"]')).toHaveCount(1)
          say('written', composer, await written())
        } catch (error) {
          await phone.screenshot({ path: `${PICS}/failed-5-${composer}.png` }).catch(() => undefined)
          throw error
        } finally {
          await phone.context().close()
        }
      })
    }
    await step('5b. With a mouse, a space stays a space.', async () => {
      const desk = await (await context.browser()!.newContext({ viewport: { width: 1280, height: 860 } })).newPage()
      try {
        await open(desk, 'off')
        await expect(hintOf(desk)).toContainText(CHATS.off.words, { timeout: 30_000 })
        await expect(hintOf(desk).getByText('Space', { exact: true })).toBeHidden()
        await composerOf(desk).click()
        await desk.keyboard.press('Space')
        await desk.waitForTimeout(500)
        expect((await composerOf(desk).textContent()) ?? '').not.toContain('Empty the cache')
      } finally {
        await desk.context().close()
      }
    })
    await step('6. No idea, no suggestion, and no second try.', async () => {
      await open(page, 'done')
      await until('the model was asked', async () => asks.some(({ text }) => text.includes(CHATS.done.asked)))
      await page.waitForTimeout(3_000)
      await expect(hintOf(page)).toHaveCount(0)
      say('no idea', await call('harness::next-prompt', { session_id: 'console-try-done' }))
      expect(asks.filter(({ text }) => text.includes(CHATS.done.asked))).toHaveLength(1)
      await page.screenshot({ path: `${PICS}/6-none.png` })
    })
    say('failed steps', failed)
    expect(failed).toEqual([])
    say('ALL STEPS DONE')
  } catch (error) {
    await page.screenshot({ path: `${PICS}/failed.png` }).catch(() => undefined)
    throw error
  } finally {
    writing.kill('SIGTERM')
    await router.shutdown().catch(() => undefined)
  }
})
