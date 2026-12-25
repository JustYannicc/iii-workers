// The send button's Resume in a real console: after an error, a Stop, a Stop with a message in the queue,
// and a restart of the harness. All of it in the old message box and in the new one.
import { button, call, check, composer, end, failing, newChat, newest, page, picture, said, say, step, until, wait } from './page.mjs'

const resume = page.locator('button[aria-label="resume"]:visible') // not the queue's own, nor the hidden one of the old message box's narrow form
const stop = button(/stop generating/i)
const shown = (l) => l.isVisible()
const SLOW = 'Tell me which trees grow well next to the garden gate, slow please'
const whole = async (n = 1) => (await said('assistant')).join('\n').split('three').length > n
const answering = () => until(async () => /made-up model/.test((await said('assistant')).join()), 30_000)

for (const box of ['classic', 'rich']) {
  await failing(false)
  await page.evaluate((choice) => localStorage.setItem('iii-composer', choice), box)
  await page.reload()
  await composer.waitFor()
  await newChat().catch(() => {})
  console.log(`== the ${box} message box`)
  await step(`error ${box}`, async () => {
    await failing(true)
    await say('Which trees grow well next to the garden gate?')
    check('after an error the button says Resume', (await until(() => shown(resume), 120_000)) !== null)
    await picture(`resume-after-an-error-${box}`)
    await composer.pressSequentially('And')
    check('with a text written it is Send again', !(await shown(resume)) && (await shown(button(/^send( message)?$/i))))
    await composer.press('Backspace'); await composer.press('Backspace'); await composer.press('Backspace')
    check('with the text gone it is Resume again', (await until(() => shown(resume), 5_000)) !== null)
    await composer.press('Enter'); await wait(1_500)
    check('Enter alone does not resume', await shown(resume))
    await failing(false)
    await resume.click()
    check('a click goes on and the answer comes', (await until(() => whole(), 40_000)) !== null)
    check('nothing was added in the person\'s name', (await said('user')).length === 1, `${(await said('user')).length} messages of the person`)
    await wait(1_500)
    check('and Resume is gone', !(await shown(resume)))
    await picture(`resume-gone-on-${box}`)
  })
  await failing(false)

  await step(`stop ${box}`, async () => {
    await newChat()
    await say(SLOW)
    await answering(); await wait(1_000)
    await stop.click()
    const ms = await until(() => shown(resume), 20_000)
    check('after a Stop the button says Resume', ms !== null, `${ms} ms`)
    await resume.click(); await wait(300)
    check('a second click on Stop, just as Resume appears, does nothing', await shown(resume))
    await page.setViewportSize({ width: 1900, height: 860 })
    await picture(`resume-wide-${box}`)
    await page.setViewportSize({ width: 1180, height: 760 })
    await picture(`resume-after-a-stop-${box}`)
    await resume.click()
    check('it goes on', (await until(() => whole(), 60_000)) !== null)
  })

  await step(`queue ${box}`, async () => {
    await newChat()
    await say(SLOW)
    await answering()
    await composer.click(); await composer.pressSequentially('Pears, once', { delay: 3 }); await composer.press('Enter')
    await wait(1_000)
    await stop.click()
    check('a Stop with a message in the queue: Resume shows', (await until(() => shown(resume), 20_000)) !== null)
    await wait(3_000)
    check('there is one Resume, not two', (await button(/^resume$/i).count()) === 1)
    check('and the queued message waits', !(await said('assistant')).join().includes('Pears, once'))
    await picture(`resume-with-a-queue-${box}`)
    await resume.click()
    check('Resume sends it', (await until(async () => (await said('assistant')).join().includes('Pears, once'), 90_000)) !== null)
  })

  await step(`restart ${box}`, async () => {
    await newChat()
    await say(SLOW)
    await answering(); await wait(1_000)
    await call('compose::restart', { worker: 'harness' }, 60_000).catch((e) => console.log(`restart: ${String(e.message ?? e).slice(0, 120)}`))
    const either = await until(async () => (await shown(resume)) || (await whole()), 90_000)
    const went = await whole()
    check('after a restart it goes on by itself or offers Resume', either !== null, went ? 'by itself' : 'Resume')
    await picture(`resume-after-a-restart-${box}`)
    if (!went && either !== null) {
      await resume.click()
      check('and goes on', (await until(() => whole(), 60_000)) !== null)
    }
  })
}

await step('twice', async () => {
  const { session_id } = await newest()
  const state = await call('harness::resume::get', { session_id })
  check('a finished chat has nothing to go on with', state.why_not === 'nothing' && !state.how, JSON.stringify(state))
})
await end()
