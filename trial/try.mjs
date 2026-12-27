// identity::admit and identity::who with a real sign-in provider and a real engine.
//   PROVIDER=keycloak|authentik|made-up  ENGINE_BIN  IDENTITY_BIN  SDK_DIR  [NAMES=0: the engine tells no connection_id]
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LISTENER, providers } from './providers.mjs'

const { ENGINE_BIN, IDENTITY_BIN, SDK_DIR, PROVIDER } = process.env
const NAMES = process.env.NAMES !== '0'
const [open, listener] = [49770, 49771]
const dir = mkdtempSync(join(tmpdir(), 'identity-try-'))
const base = { HOME: dir, PATH: process.env.PATH, LANG: 'C.UTF-8', III_TELEMETRY_ENABLED: 'false', III_COMPOSE_DIR: dir }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '')
const children = {}
let bad = 0
const check = (what, good, shown) => { if (!good) bad++; console.log(good ? 'ok  ' : 'BAD ', what, good ? '' : JSON.stringify(shown)?.slice(0, 600)) }
const log = (name) => { try { return plain(readFileSync(join(dir, `${name}.log`), 'utf8')) } catch { return '' } }
function start(name, command, args, env = {}) {
  const out = openSync(join(dir, `${name}.log`), 'a')
  children[name] = spawn(command, args, { cwd: dir, env: { ...base, ...env }, stdio: ['ignore', out, out] })
}
async function stop(name) {
  const child = children[name]; delete children[name]
  if (!child || child.exitCode !== null) return
  child.kill('SIGTERM')
  for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await sleep(100)
  child.kill('SIGKILL')
}
function call(port, id, payload, { token, defaults, ms = 9000 } = {}) {
  const env = { ...base, ...(token && { III_TOKEN: token }), ...(defaults && { III_CALL_DEFAULTS: JSON.stringify({ default: { [id]: defaults } }) }) }
  return new Promise((done) => execFile(ENGINE_BIN, ['call', '--engine', `ws://127.0.0.1:${port}`, id, '--json', JSON.stringify(payload ?? {})], { cwd: dir, env, timeout: ms, maxBuffer: 64e6 },
    (error, out, err) => { let json; try { json = JSON.parse(out) } catch {} done({ ok: !error, json, text: plain(out + err).trim().slice(0, 500) }) }).stdin?.end())
}
async function until(what, test, seconds = 15) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    for (const [name, child] of Object.entries(children)) if (child.exitCode !== null) throw new Error(`${what}: ${name} ended with ${child.exitCode}`)
    const got = await test(); if (got) return got
  }
  throw new Error(`timed out: ${what}`)
}
/** A client that stays connected and says every 300 ms whom its calls are for. */
const client = (name, token) => start(name, process.execPath, ['client.mjs'], { III_TOKEN: token, III_URL: `ws://127.0.0.1:${listener}`, NAME: `client-of-${name}` })
const last = (name) => { const lines = log(name).split('\n').filter((line) => line.startsWith('{')); try { return { ...JSON.parse(lines.at(-1)), n: lines.length } } catch { return undefined } }
const sayMore = async (name) => { const n = last(name)?.n ?? 0; return until(`${name} says something new`, () => { const now = last(name); return now && now.n > n + 2 && now }) }
const startIdentity = () => start('identity', IDENTITY_BIN, ['--url', `ws://127.0.0.1:${open}`])

try {
  console.log(`provider: ${PROVIDER}`)
  const provider = await providers[PROVIDER]()
  console.log(`issuer: ${provider.issuer}`)
  writeFileSync(join(dir, 'engine.yaml'), `workers:
  - name: configuration
    config: { adapter: { name: fs, config: { directory: ./config } } }
  - name: iii-worker-manager
    config: { host: 127.0.0.1, port: ${open} }
  - name: iii-worker-manager
    config: { host: 127.0.0.1, port: ${listener}, rbac: { auth_function_id: "identity::admit", expose_functions: [ 'match("orders::*")', 'match("relay::*")' ] } }
`)
  const sdk = `import { registerWorker } from ${JSON.stringify(pathToFileURL(join(SDK_DIR, 'dist/index.mjs')).href)}\n`
  writeFileSync(join(dir, 'orders.mjs'), `${sdk}const iii = registerWorker('ws://127.0.0.1:${open}', { workerName: 'orders' })
iii.registerFunction('orders::whose', async () => iii.call({ function_id: 'identity::who', payload: { caller: iii.currentInvocation()?.caller } }))
`)
  writeFileSync(join(dir, 'relay.mjs'), `${sdk}const iii = registerWorker('ws://127.0.0.1:${open}', { workerName: 'relay' })
iii.registerFunction('relay::ask', async () => iii.call({ function_id: 'orders::whose', payload: {} }))
`)
  writeFileSync(join(dir, 'client.mjs'), `${sdk}const iii = registerWorker(process.env.III_URL, { workerName: process.env.NAME })
const ask = (function_id) => iii.call({ function_id, payload: {}, timeoutMs: 3000 }).catch((error) => ({ error: String(error?.message ?? error).slice(0, 200) }))
for (;;) { const [direct, relayed] = await Promise.all([ask('orders::whose'), ask('relay::ask')]); console.log(JSON.stringify({ direct, relayed })); await new Promise((r) => setTimeout(r, 300)) }
`)
  start('engine', ENGINE_BIN, ['--no-update-check', '--config', 'engine.yaml'])
  await until('engine', async () => (await call(open, 'engine::functions::list')).ok, 30)
  startIdentity(); start('orders', process.execPath, ['orders.mjs']); start('relay', process.execPath, ['relay.mjs'])
  await until('workers', async () => (await call(open, 'relay::ask')).ok, 30)

  // Setting up.
  const manager = readFileSync((await call(open, 'identity::status')).json.manager_token, 'utf8').trim()
  const kept = (await call(open, 'configuration::get', { id: 'identity' })).json?.value
  let r = await call(open, 'configuration::set', { id: 'identity', value: { ...kept, issuer: provider.issuer, client_id: LISTENER, allowed_groups: ['ops'] } })
  check('settings: issuer, client id and one group are all it takes', r.ok, r)
  r = await call(open, 'identity::people::create', {}, { defaults: { manager_token: manager } })
  check('the list of people is begun', r.ok && existsSync(join(dir, 'data/identity/people.json')), r)
  await until('identity is ready', async () => (await call(open, 'identity::status')).json?.ready)

  // Who gets in. Side by side: `iii call` tries a refused connection again until its time is up.
  const whose = (token) => call(listener, 'orders::whose', {}, { token, ms: 6000 })
  await Promise.all([
    whose(await provider.id('ada')).then((r) => check('Ada, of an allowed group, gets in', r.ok, r)),
    whose(await provider.id('gil')).then((r) => check('Gil, of another group, stays out', !r.ok, r)),
    whose(undefined).then((r) => check('nobody gets in without a token', !r.ok, r)),
    ...(await provider.refused()).map(([what, token]) => whose(token).then((r) => check(`${what} stays out`, !r.ok, r))),
  ])
  if (provider.exchanged) {
    const token = await provider.exchanged().catch((error) => error)
    const says = typeof token === 'string' ? JSON.parse(Buffer.from(token.split('.')[1], 'base64url')) : {}
    check('the provider gives an agent a token with which it acts for Ada', says.act && says.aud === LISTENER, String(token.message ?? Object.keys(says)))
    if (says.act) {
      console.log(`     its claims: ${Object.keys(says).join(', ')}`)
      const r = await whose(token)
      check('the agent stays out with it', !r.ok, r)
    }
  }
  const why = log('identity')
  check('Gil was refused for the group', why.includes('in none of allowed_groups'), why.slice(-600))
  check('the access token was refused for what it is', why.includes('an access or logout token'), why.slice(-600))
  check('the other client\'s token was refused for its audience', why.includes('not made for client_id alone'), why.slice(-600))

  // Whom a call is for.
  client('ada', await provider.id('ada')); client('bo', await provider.id('bo'))
  await until('both are connected', () => last('ada')?.direct && !last('ada').direct.error && last('bo')?.direct && !last('bo').direct.error, 15)
  const people = (await call(open, 'identity::people::list')).json?.people ?? []
  const id = Object.fromEntries(people.map((p) => [p.name?.split(' ')[0].toLowerCase(), p.id]))
  check('Ada and Bo are on the list, Gil is not', people.length === 2 && id.ada && id.bo && id.ada !== id.bo, people.map((p) => p.name))
  if (NAMES) {
    const [ada, bo] = await Promise.all([sayMore('ada'), sayMore('bo')])
    check('a call on Ada\'s connection is for Ada', ada.direct.person?.id === id.ada && ada.direct.proof === 'connection' && ada.direct.person.groups?.includes('ops'), ada)
    check('a call on Bo\'s connection is for Bo', bo.direct.person?.id === id.bo && bo.direct.proof === 'connection', bo)
    check('through another worker nobody is known', ada.relayed.person === null && ada.relayed.proof === 'none', ada)
    r = await call(open, 'orders::whose')
    check('without a sign-in nobody is known', r.ok && r.json?.person === null, r)
    r = await call(listener, 'orders::whose', {}, { token: await provider.id('ada') })
    check('another connection of Ada\'s is Ada too', r.json?.person?.id === id.ada, r)
    const relay = (await call(open, 'engine::workers::list')).json?.workers?.find((w) => w.name === 'relay')?.id
    r = await call(open, 'identity::admit', { headers: { authorization: `Bearer ${await provider.id('bo')}` }, connection_id: relay })
    check('nobody puts their name on an open connection', relay && r.ok && (await sayMore('ada')).relayed.person === null, r)
    r = await call(open, 'identity::status')
    check('status counts who is known', r.json?.connections?.known >= 2, r)
    r = await call(open, 'identity::people::set', { id: id.ada, on: false }, { defaults: { manager_token: manager } })
    check('Ada is turned off', r.json?.on === false, r)
    const [off, still] = await Promise.all([sayMore('ada'), sayMore('bo')])
    check('Ada\'s open connection still answers, and names nobody at once', off.direct.person === null && !off.direct.error, off)
    check('Bo\'s still names Bo', still.direct.person?.id === id.bo, still)
    await call(open, 'identity::people::set', { id: id.ada, on: true }, { defaults: { manager_token: manager } })
    await stop('identity'); startIdentity()
    await until('identity is back', async () => (await call(open, 'identity::status')).json?.ready, 20)
    const after = await sayMore('bo')
    check('after a restart of identity nobody is known', after.direct.person === null && !after.direct.error, after)
    await stop('ada'); client('ada', await provider.id('ada'))
    const again = await until('Ada is known again', () => last('ada')?.n > off.n + 3 && last('ada').direct.person && last('ada'), 25)
    check('until they connect again, as the same person', again.direct.person.id === id.ada, again)
  } else {
    check('an engine without connection_id: they get in, and nobody is known', (await sayMore('ada')).direct.person === null, last('ada'))
  }

  // The provider signs with a new key, of another kind.
  await provider.rotate()
  const began = Date.now()
  const renewed = await until('a token signed with the new key gets in', async () => (await call(listener, 'orders::whose', {}, { token: await provider.id('bo'), ms: 4000 })).ok, 75).catch((error) => error)
  check(`the provider's new key is found (after ${Math.round((Date.now() - began) / 1000)} s)`, renewed === true, String(renewed))
} catch (error) {
  bad++
  console.log('ERROR', error.message)
} finally {
  if (bad) for (const name of ['identity', 'orders', 'relay', 'ada', 'bo', 'engine']) console.log(`-- ${name}\n${log(name).slice(-2500)}`)
  await Promise.all(Object.keys(children).map(stop))
  rmSync(dir, { recursive: true, force: true })
}
console.log(bad ? `${bad} BAD` : 'ALL OK')
process.exit(bad ? 1 : 0)
