// Where the real Claude Code compacts a conversation with the settings iii's worker writes. The model is made up: it says how
// many tokens it was sent. Usage: node window.mjs CLAUDE
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const claude = process.argv[2]
const VAR = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', PCT = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', M = 'claude-opus-5-6'
const at = (n) => ({ modelSettings: { [M]: { autoCompactWindow: n } } })
const env = (o) => ({ env: o })
// what, tokens of the second answer, iii's settings, the person's, compacts?
const cases = [
  ['nothing said (as before)', 380_000, {}, {}, null],
  ['default 400k', 380_000, { ...env({ [VAR]: '' }), ...at(400_000) }, {}, true],
  ['default 400k, a chat of 150k', 150_000, { ...env({ [VAR]: '' }), ...at(400_000) }, {}, false],
  ['the person saved 600k', 380_000, env({ [VAR]: '' }), at(600_000), false],
  ['the person has the variable at 200k, repeated', 190_000, env({ [VAR]: '200k' }), env({ [VAR]: '200k' }), true],
  ['160k chosen in iii', 150_000, env({ [VAR]: '160000', [PCT]: '' }), {}, true],
  ['160k chosen in iii, the person saved 600k', 150_000, env({ [VAR]: '160000', [PCT]: '' }), at(600_000), true],
  ["only at the model's limit", 380_000, env({ [VAR]: '1000000', [PCT]: '' }), at(400_000), false],
  ['160k chosen, the person has a share of 50 %, a chat of 100k', 100_000, env({ [VAR]: '160000', [PCT]: '' }), env({ [PCT]: '50' }), false],
  ['the same without clearing the share', 100_000, env({ [VAR]: '160000' }), env({ [PCT]: '50' }), null],
]
async function one([what, tokens, ours, theirs, expected]) {
  const home = mkdtempSync(join(tmpdir(), 'window-')), work = join(home, 'work'); let big = false, asked = 0
  mkdirSync(join(home, '.claude'), { recursive: true }); mkdirSync(work)
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify(theirs)); writeFileSync(join(home, 'ours.json'), JSON.stringify(ours))
  const server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"input_tokens":10}') }
      asked++; const r = JSON.parse(body); const input = big ? tokens : 1_000; const text = 'Noted. <summary>The chat so far.</summary>'
      const message = { id: `msg_${asked}`, type: 'message', role: 'assistant', model: r.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: input, output_tokens: 1 } }
      if (!r.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' })) }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('message_start', { message }); send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }); send('content_block_stop', { index: 0 })
      send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } }); send('message_stop', {}); res.end()
    })
  }).listen(0, '127.0.0.1')
  await new Promise((r) => server.on('listening', r))
  const id = randomUUID(); let last = ''
  const turn = (n) => new Promise((done) => {
    const p = spawn(claude, ['-p', '--model', M, '--settings', join(home, 'ours.json'), ...(n ? ['--resume', id] : ['--session-id', id]), `Message ${n}`], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
      env: { HOME: home, PATH: process.env.PATH, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'made-up', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' } })
    p.stdout.on('data', (d) => (last += d)); p.stderr.on('data', (d) => (last += d)); const t = setTimeout(() => p.kill('SIGKILL'), 45_000); p.on('close', (c) => { clearTimeout(t); done(c) })
  })
  const codes = [await turn(0)]; big = true; codes.push(await turn(1)); codes.push(await turn(2))
  let lines = []
  try { const d = join(home, '.claude/projects'); for (const f of readdirSync(d, { recursive: true })) if (String(f).endsWith('.jsonl')) lines.push(...readFileSync(join(d, String(f)), 'utf8').split('\n').filter((l) => l.includes('"compact_boundary"')).map((l) => JSON.parse(l))) } catch {}
  server.close(); rmSync(home, { recursive: true, force: true })
  const compacted = lines.some((l) => l.subtype === 'compact_boundary' && l.compactMetadata?.trigger === 'auto'); const broken = codes.some((c) => c !== 0)
  const ok = !broken && (expected === null || expected === compacted)
  return { ok, line: `${broken ? 'BROKEN' : expected === null ? 'seen  ' : ok ? 'ok    ' : 'FAIL  '} ${what}: at ${tokens / 1000}k ${compacted ? 'it compacted' : 'it went on'}${broken ? ` (codes ${codes}) ${last.slice(-300)}` : ''}` }
}
const results = []
for (let i = 0; i < cases.length; i += 4) results.push(...(await Promise.all(cases.slice(i, i + 4).map(one))))
for (const r of results) console.log(r.line)
process.exit(results.every((r) => r.ok) ? 0 : 1)
