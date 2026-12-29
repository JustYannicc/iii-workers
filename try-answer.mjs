// "Done" and "That's yours" on the line "Waiting on you", in a real console with the real harness.
import { chmod, rm, writeFile } from 'node:fs/promises'
import { button, call, check, end, newChat, page, picture, said, say, step, until, wait } from './page.mjs'

const row = page.locator('[data-thread-now]').first()
const flat = (text) => text.replace(/\s+/g, ' ').trim()
const words = async () => flat(await row.innerText({ timeout: 1_000 }).catch(() => ''))
const idle = () => until(async () => !(await button(/stop generating/i).isVisible()), 60_000)
const done = page.getByRole('button', { name: 'Done: Wake the Mac' })
const yours = page.getByRole('button', { name: "That's yours: Wake the Mac" })
const actions = async () => (await call('harness::needs-you::list', {})).items.filter((i) => i.kind === 'action')
const mine = async () => (await said('user')).map(flat)
await writeFile('/tmp/iphone-tests', '#!/bin/sh\nuntil [ -e /tmp/mac-is-awake ]; do sleep 1; done\n'); await chmod('/tmp/iphone-tests', 0o755)
await rm('/tmp/mac-is-awake', { force: true })
const ask = async () => {
  await say('Run the iPhone tests')
  check('the end of the chat says what only the person can do', (await until(async () => /Waiting on you/.test(await words()), 60_000)) !== null, await words())
  await idle()
  check('with both buttons', (await until(async () => (await done.isVisible()) && (await yours.isVisible()), 10_000)) !== null, await words())
}

await step('how it looks', async () => {
  await ask()
  await picture('desktop-dark')
  await page.emulateMedia({ colorScheme: 'light' }); await picture('desktop-light'); await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 }); await wait(800)
  await picture('phone-dark')
  for (const [name, b] of [['Done', done], ["That's yours", yours]]) {
    const box = await b.boundingBox()
    check(`${name} is whole on a phone's width`, box !== null && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box))
  }
  await page.setViewportSize({ width: 1180, height: 760 }); await wait(500)
})

await step("That's yours", async () => {
  await yours.dblclick()
  check('it goes out as a message', (await until(async () => (await mine()).some((t) => t.includes("That isn't mine to do.")), 20_000)) !== null, (await mine()).at(-1))
  await idle(); await wait(1_500)
  check('once, though clicked twice', (await mine()).filter((t) => t.includes("That isn't mine to do.")).length === 1)
  check("with none of the agent's words", !(await mine()).at(-1).includes('Mac'), (await mine()).at(-1))
  check('the agent answers it', (await said('assistant')).at(-1).includes("That isn't mine to do."))
  check('the line asks for nothing any more', (await until(async () => !/on you/.test(await words()), 20_000)) !== null, await words())
  check('the tests are still waited for', (await until(async () => /Waiting/.test(await words()), 20_000)) !== null, await words())
  check('nor does the list', (await until(async () => (await actions()).length === 0, 20_000)) !== null)
  await picture('sent-back')
})

await step('Done', async () => {
  await newChat(); await ask()
  await page.reload(); await page.getByLabel('message composer').waitFor()
  // A reload opens a new chat: back into the newest one.
  await page.locator('[data-row-variant]').filter({ hasText: 'iPhone tests' }).first().click()
  check('the buttons are there after a reload', (await until(() => done.isVisible(), 30_000)) !== null, await words())
  await done.focus(); await page.keyboard.press('Enter')
  check('the keyboard sends it', (await until(async () => (await mine()).some((t) => t.includes('I did what you said only I can do.')), 20_000)) !== null, (await mine()).at(-1))
  await idle()
  check('the line asks for nothing any more', (await until(async () => !/on you/.test(await words()), 20_000)) !== null, await words())
  check('nor does the list', (await until(async () => (await actions()).length === 0, 20_000)) !== null)
  await picture('done')
})
await end()
