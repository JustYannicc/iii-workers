// A command in a chat's terminal opens a page: whose tab is it, and can the chat's agent use it?
// An engine with iii's released browser worker is there already (TRY_URL); the IDE worker is this commit's.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
const WEB = 27336, URL_ = process.env.TRY_URL
if (!URL_) throw new Error('no engine named')
const { registerWorker } = createRequire(process.env.TRY_SDK)('iii-sdk')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync('/tmp/n15-pages-'), logs = process.env.TRY_LOGS
rmSync(logs, { recursive: true, force: true }); mkdirSync(logs, { recursive: true }); mkdirSync(`${dir}/tmp`)
const env = { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: dir, TMPDIR: `${dir}/tmp`, SHELL: '/bin/bash', III_URL: URL_, III_ENGINE_URL: URL_, III_ENGINE_WS_URL: URL_, III_TELEMETRY_ENABLED: 'false', OTEL_ENABLED: 'false', III_NAMESPACE: 'default', III_COMPOSE_DIR: dir }
const kids = []
const start = (name, bin, args) => { const fd = openSync(`${logs}/${name}.log`, 'w'); kids.push(spawn(bin, args, { cwd: dir, env, stdio: ['ignore', fd, fd] })) }
const seen = []
const web = createServer((q, a) => { seen.push(q.url); a.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Made up sign-in</title><label>Code <input id=code></label><p>ABCD-1234</p>') })
let red = 0
const check = (what, good, more = '') => { if (!good) red++; console.log(`${good ? 'ok ' : 'RED'} ${what}${good && !more ? '' : ` ${typeof more === 'string' ? more : JSON.stringify(more)}`.slice(0, 500)}`) }
const until = async (what, look, ms = 15000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { last = await look().catch((e) => String(e?.message ?? e)); if (last && typeof last !== 'string') return last; await sleep(250) } console.log(`RED never: ${what}: ${JSON.stringify(last)?.slice(0, 400)}`); red++; return undefined }
let iii
try {
  await new Promise((d) => web.listen(WEB, '127.0.0.1', d))
  start('ide', process.env.TRY_IDE, ['--config', process.env.TRY_CONFIG, '--url', URL_])
  iii = registerWorker(URL_, { workerName: 'n15-try', otel: { enabled: false } })
  const OUT = 'iii::shell-ui::pty-output::console-0f8fad5b-d9cb-469f-a165-70867728950e'
  iii.registerFunction(OUT, async (e) => { out += e.data ? Buffer.from(e.data, 'base64').toString() : ''; return {} })
  let out = ''
  const call = (function_id, payload, timeoutMs = 20000) => iii.call({ function_id, payload, timeoutMs })
  const tabs = async () => (await call('browser::sessions::list', {})).sessions
  await until('the browser answers', tabs); await until('the ide answers', () => call('shell::pty::sessions', {}))
  const open = (more = {}) => call('shell::pty::open', { cwd: dir, cols: 100, rows: 30, output_function_id: OUT, ...more })
  const type = (t, data) => call('shell::pty::write', { session_id: t.session_id, access_key: t.access_key, data: Buffer.from(data).toString('base64') })
  const told = (name) => until(name, async () => existsSync(`${dir}/${name}.rc`) && { text: readFileSync(`${dir}/${name}.txt`, 'utf8'), rc: readFileSync(`${dir}/${name}.rc`, 'utf8').trim() })

  const mine = await open({ conversation_id: 'chat-a' })
  await type(mine, `"$BROWSER" 'http://127.0.0.1:${WEB}/sign-in?code=1' 2> one.txt; echo $? > one.rc\n`)
  const one = await told('one')
  check('the script ends well and prints the address', one?.rc === '0' && one.text.includes('/sign-in?code=1'), one)
  const tab = await until('the tab is there', async () => (await tabs()).find((t) => t.url.includes('/sign-in')))
  check('the tab belongs to the chat', (tab?.conversation_id ?? tab?.conversation?.id) === 'chat-a', tab)
  check('no agent is shown at work there', tab && tab.holder?.kind !== 'agent', tab?.holder ?? 'holder: none')
  // The chat's agent, as iii counts any caller that names nobody else: it reads the page and acts in it.
  const look = await call('browser::snapshot', { session_id: tab.session_id })
  check("the chat's agent sees the page", JSON.stringify(look).includes('ABCD-1234'), look)
  const act = await call('browser::evaluate', { session_id: tab.session_id, expression: "document.querySelector('#code').value = 'x'; document.title" })
  check("the chat's agent can act in it", act.ok === true, act)
  const after = (await tabs()).find((t) => t.session_id === tab.session_id)
  check('now an agent of this chat is shown there', after?.holder?.kind === 'agent' && after.holder.conversation?.id === 'chat-a', after?.holder)

  await type(mine, `"$BROWSER" 'file:///etc/hostname' 2> two.txt; echo $? > two.rc\n`)
  const two = await told('two'); check('a file is refused', two?.rc === '1', two)
  await type(mine, `for i in 1 2 3 4 5 6 7; do "$BROWSER" "http://127.0.0.1:${WEB}/many-$i" 2>/dev/null; done; echo > three.txt; echo $? > three.rc\n`)
  await told('three'); await sleep(4000)
  const many = (await tabs()).filter((t) => t.url.includes('/many-')).length
  check('five in a minute, the first one counted', many === 4, `${many} more tabs`)

  const plain = await open()
  await type(plain, `echo "[$BROWSER]" > four.txt; echo 0 > four.rc\n`)
  const four = await told('four'); check('a terminal outside a chat gets no BROWSER', four?.text.trim() === '[]', four)
  const own = await open({ conversation_id: 'chat-a', env: { BROWSER: '/bin/true' } })
  await type(own, `echo "[$BROWSER]" > five.txt; echo 0 > five.rc\n`)
  const five = await told('five'); check('one that is set stays', five?.text.trim() === '[/bin/true]', five)
  const folders = () => readdirSync(`${dir}/tmp`).filter((f) => f.startsWith('iii-terminal-')).length
  const before = folders()
  await call('shell::pty::close', { session_id: mine.session_id, access_key: mine.access_key }); await sleep(1500)
  check('its folder is gone with the terminal', before === 1 && folders() === 0, `${before} -> ${folders()}`)
  check('the page was asked for once', seen.filter((u) => u.startsWith('/sign-in')).length === 1, seen)
} catch (e) { red++; console.log('RED', e?.stack ?? e) } finally {
  await iii?.shutdown?.().catch(() => {})
  for (const k of kids.reverse()) k.kill('SIGTERM'); await sleep(2000); for (const k of kids) k.kill('SIGKILL')
  web.close(); web.closeAllConnections?.(); rmSync(dir, { recursive: true, force: true })
  console.log(red ? `-- ${red} RED` : '-- ALL GREEN'); process.exit(red ? 1 : 0)
}
