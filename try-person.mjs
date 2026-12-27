// "Needs you" in a real console: an agent says what only the person can do; the chat list and the end of the chat say it; it goes by itself.
import { chmod, rm, writeFile } from 'node:fs/promises'
import { button, call, check, composer, end, newChat, newest, page, picture, said, say, step, until, wait } from './page.mjs'

const row = page.locator('[data-thread-now]').first()
const flat = (text) => text.replace(/\s+/g, ' ').trim()
const words = async () => flat(await row.innerText({ timeout: 1_000 }).catch(() => ''))
const idle = () => until(async () => !(await button(/stop generating/i).isVisible()), 60_000)
const inList = page.locator('[data-row-variant]').filter({ hasText: 'iPhone tests' }).first()
const listed = async () => flat(await inList.innerText({ timeout: 1_000 }).catch(() => ''))
const last = async () => (await said('assistant')).at(-1) ?? ''
const ASK = 'Run the iPhone tests'
const AWAKE = '/tmp/mac-is-awake'
await writeFile('/tmp/iphone-tests', `#!/bin/sh\nuntil [ -e ${AWAKE} ]; do sleep 1; done\n`); await chmod('/tmp/iphone-tests', 0o755)
await rm(AWAKE, { force: true })

await step('says it', async () => {
  await say(ASK)
  const ms = await until(async () => /Waiting on you/.test(await words()), 60_000)
  check('the end of the chat says what only the person can do', ms !== null && /Wake the Mac/.test(await words()), `${ms} ms: ${await words()}`)
  await idle()
  check('it still does once the turn is over', /Waiting on you.*Wake the Mac/.test(await words()), await words())
  check('the chat list says "Needs you"', (await until(async () => /Needs you/.test(await listed()), 20_000)) !== null, await listed())
  check('and neither Working nor Waiting', !/Working|Waiting/.test(await listed()), await listed())
  const { items } = await call('harness::needs-you::list', {})
  check('it counts as "needs you" for everybody who reads that', items.some((i) => i.kind === 'action' && i.summary === 'Wake the Mac'), JSON.stringify(items).slice(0, 400))
})

await step('beside the others', async () => {
  await newChat()
  await say('Remind me of the bakery')
  await until(async () => /three/.test(await last()), 30_000); await idle()
  await say('call harness::observe {"function_id":"harness::on-timer","args":{"in_ms":1500000},"label":"The bakery opens"}')
  check('a timer only waits', (await until(async () => /Waiting/.test(await words()) && !/on you/.test(await words()), 45_000)) !== null, await words())
  await idle()
  await newChat()
  await say('Write the release notes, slow')
  await until(() => button(/stop generating/i).isVisible(), 20_000)
  await wait(3_000)
  await picture('list-needs-you-waiting-working')
  await inList.click()
  await until(async () => /Waiting on you/.test(await words()), 20_000)
  await picture('needs-you')
  await page.emulateMedia({ colorScheme: 'light' })
  await picture('needs-you-light')
  await page.emulateMedia({ colorScheme: 'dark' })
})

await step('details', async () => {
  await row.getByRole('button', { name: 'Details: Wake the Mac' }).click()
  const list = page.getByRole('list', { name: 'For: Wake the Mac' })
  await list.waitFor()
  check('Details name what waits for it', /iphone-tests/.test(flat(await list.innerText())), flat(await list.innerText()))
  await picture('needs-you-details')
})

await step('restarts', async () => {
  await page.reload(); await page.getByLabel('message composer').waitFor()
  check('it is there after a reload', (await until(async () => /Needs you/.test(await listed()), 30_000)) !== null, await listed())
  console.log('restart:', JSON.stringify(await call('compose::restart', { container: 'harness' }, 120_000)).slice(0, 200))
  check('and after a restart of the harness', (await until(async () => (await call('harness::needs-you::list', {})).items.some((i) => i.kind === 'action'), 60_000)) !== null)
  check('the list says it again', (await until(async () => /Needs you/.test(await listed()), 60_000)) !== null, await listed())
})

await step('it is done', async () => {
  await inList.click()
  await until(async () => /Waiting on you/.test(await words()), 30_000)
  await writeFile(AWAKE, '')
  check('when the wait ends the agent goes on by itself', (await until(async () => /all 48 pass/.test(await last()), 60_000)) !== null, flat(await last()).slice(0, 160))
  await idle()
  check('and nothing says "Needs you" any more', (await until(async () => !/on you/.test(await words()) && !/Needs you/.test(await listed()), 30_000)) !== null, `${await words()} | ${await listed()}`)
  await picture('needs-you-over')
})

await step('the person writes', async () => {
  await rm(AWAKE, { force: true })
  await newChat()
  await say(ASK)
  check('a second chat says it too', (await until(async () => /Waiting on you/.test(await words()), 60_000)) !== null, await words())
  await idle()
  await say('Pears, once')
  const ms = await until(async () => !/on you/.test(await words()), 20_000)
  check('writing takes it away', ms !== null, `${ms} ms: ${await words()}`)
  check('and the wait stays', (await until(async () => /Waiting/.test(await words()) && !/on you/.test(await words()), 20_000)) !== null, await words())
  const { items } = await call('harness::needs-you::list', {})
  check('nobody is called any more', !items.some((i) => i.kind === 'action'), JSON.stringify(items).slice(0, 200))
  await idle()
})

await step('not for this', async () => {
  for (const [what, why] of [['Approve this', "can't ask for a yes"], ['Paste the API key', "can't ask for a secret"]]) {
    await say(`call harness::waiting::needs-person ${JSON.stringify({ what })}`)
    const seen = await until(async () => (await last()).includes(why), 45_000)
    check(`"${what}" is refused`, seen !== null, flat(await last()).slice(0, 220))
    await idle()
  }
  const { items } = await call('harness::needs-you::list', {})
  check('and nothing stands in the list for it', !items.some((i) => i.kind === 'action'), JSON.stringify(items).slice(0, 200))
})
await end()
