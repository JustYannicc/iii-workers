// The Waiting row in a real console: a command, a server, a sub-agent that works and one that needs approval.
import { button, call, check, end, gate, newChat, newest, page, picture, said, say, step, until, wait } from './page.mjs'

const row = page.locator('[data-thread-now]').first()
const words = async () => (await row.innerText({ timeout: 1_000 }).catch(() => '')).replace(/\s+/g, ' ').trim()
const list = page.getByRole('list', { name: 'What goes on' })
const inList = async () => (await list.innerText({ timeout: 1_000 }).catch(() => '')).replace(/\s+/g, ' ')
const idle = () => until(async () => !(await button(/stop generating/i).isVisible()), 60_000)
const start = async (fn, payload, comes) => {
  await say(`call ${fn} ${JSON.stringify(payload)}`)
  return until(async () => comes.test(await words()), 45_000)
}

await step('ends by itself', async () => {
  const ms = await start('shell::exec_bg', { command: 'sleep', args: ['12'] }, /sleep/i)
  check('a short command stands in the row', ms !== null, await words())
  await idle()
  const gone = await until(async () => (await words()) === '', 40_000)
  check('when it ends by itself the row goes, without a look at the clock', gone !== null, `${gone} ms: ${await words()}`)
})

await step('command', async () => {
  check('a background command stands at the end of the chat', (await start('shell::exec_bg', { command: 'sleep', args: ['400'] }, /sleep/i)) !== null, await words())
  await picture('row-one-command')
})

await step('server', async () => {
  // What stands behind the program's name may be a password: the row never shows it.
  const ms = await start('shell::exec_bg', { command: 'python3', args: ['-m', 'http.server', '49377', '--bind', '127.0.0.1', '--directory', '/tmp'] }, /1 server|Running 2/i)
  check('a server is told from a command', ms !== null, await words())
  await picture('row-a-server-too')
})

await step('sub-agent', async () => {
  const ms = await start('harness::spawn', { task: 'Count the pears, slow and careful', display: { name: 'Pear counter' } }, /Pear counter|sub-agent/i)
  check('a sub-agent that works comes before what only runs', ms !== null, await words())
  await picture('row-with-a-sub-agent')
  // It ends, reports, and the turn that reads the report ends too.
  await until(async () => /finished/.test((await said('assistant')).join()), 60_000)
  await idle(); await wait(1_500)
  check('when it has ended it is gone from the row', !/Pear counter/.test(await words()), await words())
  check('and nothing says that something could not be read', !/Couldn't check/.test(await words()), await words())
})

await step('details', async () => {
  await row.getByRole('button', { name: 'Details', exact: true }).click()
  await list.waitFor()
  const all = await inList()
  check('Details names each one', /sleep/.test(all) && /python3/.test(all), all)
  check('and no arguments', !/49377|400/.test(all + (await words())))
  await wait(8_000)
  check('it stays open while the row reads again', await list.isVisible())
  await picture('row-details')
  await page.setViewportSize({ width: 1900, height: 860 })
  await picture('row-details-wide')
  await page.setViewportSize({ width: 1180, height: 760 })
  await list.getByRole('button', { name: /^Stop sleep/i }).click()
  const gone = await until(async () => (await words()) !== '' && !/sleep/i.test((await inList()) + (await words())), 20_000)
  check('Stop on the line ends the command, the server stays', gone !== null && /python3/.test(await words()), `${gone} ms: ${await words()}`)
  await picture('row-one-stopped')
})

await step('reload', async () => {
  const before = await words()
  await page.reload()
  await page.getByLabel('message composer').waitFor()
  // The pane shows an empty new chat until the list of chats is there.
  const ms = await until(async () => (await said('user')).some((text) => /call shell/.test(text)) && (await words()) !== '', 30_000)
  await picture('row-after-a-reload')
  check('after a reload the same chat is open, with its row', ms !== null, `${before} -> ${await words()}`)
})

await step('restart', async () => {
  check('a second command runs', (await start('shell::exec_bg', { command: 'sleep', args: ['400'] }, /2 commands|sleep/i)) !== null, await words())
  await idle()
  console.log('restart:', JSON.stringify(await call('compose::restart', { container: 'ide' }, 90_000)).slice(0, 200))
  const line = page.getByText(/The shell worker restarted, and .* ended with it\./).first()
  check('the chat says what the restart ended', (await until(() => line.isVisible(), 60_000)) !== null, await line.innerText().catch(() => ''))
  const text = await line.innerText().catch(() => '')
  check('it names both, without arguments', /sleep/.test(text) && /python3/.test(text) && !/400|49377/.test(text), text)
  check('and nothing waits any more', (await until(async () => (await words()) === '', 20_000)) !== null, await words())
  await picture('row-a-restart-ended-it')
})

await step('approval', async () => {
  await newChat()
  await say('Pears, once')
  await until(async () => /three/.test((await said('assistant')).join()), 30_000)
  await idle()
  const { session_id } = await newest()
  await gate('manual')
  const { models } = await call('router::models::list', {})
  await call('harness::spawn', {
    task: 'call shell::exec {"command":"touch","args":["/tmp/pear"]}', display: { name: 'Tree planner' },
    parent_session_id: session_id, model: models[0].id, provider: models[0].provider, options: { functions: { allow: ['*'] } },
  })
  const card = page.getByRole('button', { name: 'approve', exact: true }).first()
  check('its card stands in the chat', (await until(() => card.isVisible(), 45_000)) !== null)
  await until(async () => /Tree planner/.test(await words()), 15_000)
  check('and the row does not say it a second time', !/needs your approval/i.test(await page.locator('[data-thread-now]').allInnerTexts().then((all) => all.join())), await words())
  await picture('row-a-sub-agent-needs-approval')
  await card.click()
  check('approved, it goes on and leaves the row', (await until(async () => !/Tree planner/.test(await words()), 60_000)) !== null, await words())
})
await end()
