// In the E2E runner's place: three new chats, one message each; then reads what the model was asked.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const { III_BIN, HARNESS_E2E_PORT: port, RECORD_DIR: dir, REQUESTS_DIR: to } = process.env
const call = (fn, payload) => JSON.parse(execFileSync(III_BIN, ['call', fn, '--port', port, '--json', JSON.stringify(payload)], { encoding: 'utf8' }))
const text = 'I have something in the downloads folder here that I need to sort. Which machine is that folder on, and can you get at it from where you run?'
const cases = {
  '1-mac': { device: { name: 'Studio Mac', form: 'computer' }, system: 'macOS', app: 'iii in Chrome' },
  '2-phone': { device: { name: 'Blue Phone', form: 'phone' }, system: 'Android', app: 'iii Mobile' },
  '3-nothing': undefined,
}
const opens = {
  '1-mac': '[This message was sent from "Studio Mac" (computer, macOS, iii in Chrome).',
  '2-phone': '[This message was sent from "Blue Phone" (phone, Android, iii Mobile).',
}
mkdirSync(to, { recursive: true })
const got = {}
let bad = 0
const check = (ok, what) => { console.log(ok ? 'ok  ' : 'BAD ', what); if (!ok) bad++ }
for (const [name, from] of Object.entries(cases)) {
  const before = new Set(readdirSync(dir))
  const sent = call('harness::send', { message: text, model: 'claude-haiku-5-5', provider: 'anthropic', session: { title: 'Downloads' }, options: { functions: { allow: [] }, ...(from && { from }) } })
  let status
  for (let i = 0; i < 120; i++) {
    status = call('harness::status', { session_id: sent.session_id }).status
    if (['completed', 'failed', 'cancelled'].includes(status)) break
    await new Promise((r) => setTimeout(r, 500))
  }
  await new Promise((r) => setTimeout(r, 2000))
  const files = readdirSync(dir).filter((f) => !before.has(f)).sort()
  console.log(name, status, 'requests:', files.length)
  check(status === 'completed', `${name}: the turn completed`)
  check(files.length === 1, `${name}: one request`)
  const raw = readFileSync(`${dir}/${files[0]}`, 'utf8')
  writeFileSync(`${to}/${name}.json`, raw)
  got[name] = JSON.parse(raw)
  const user = got[name].messages.filter((m) => m.role === 'user')
  const said = user.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join(''))).join('\n')
  check(said.includes(text), `${name}: the message is in it`)
  if (from) check(said.startsWith(opens[name]), `${name}: opens with the device`)
  else check(!raw.includes('was sent from'), `${name}: no line about a device anywhere`)
  check(!(got[name].tools ?? []).length, `${name}: no tools`)
  const real = raw.match(/\/home\/[^"\\\s]*|\/Users\/[^"\\\s]*|\/tmp\/[^"\\\s]*|fv-az[\w-]*|runner[\w-]*/g)
  console.log(name, 'keys:', Object.keys(got[name]).join(' '), '| paths or machine names:', real ? [...new Set(real)].join(' ') : 'none')
  console.log(said, '\n')
}
const line = /\[This message was sent from [^\]]*\]\s*/
const plain = (b) => JSON.stringify(b, (k, v) => (typeof v === 'string' ? v.replace(line, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\bs(ess(ion)?)?_[\w-]{8,}/g, 'ID').replace(/\d{4}-\d\d-\d\d[T ]?[\d:.]*Z?/g, 'TIME') : v), 1)
const [a, b, c] = Object.values(got).map(plain)
for (const [n, x] of [['2-phone', b], ['3-nothing', c]]) {
  const p = a.split('\n'), q = x.split('\n')
  const d = p.map((l, i) => (l === q[i] ? null : `${l.slice(0, 300)}\n   ${String(q[i]).slice(0, 300)}`)).filter(Boolean)
  check(!d.length, `1-mac and ${n} are otherwise the same`); d.slice(0, 5).forEach((l) => console.log('   ' + l))
}
process.exit(bad ? 1 : 0)
