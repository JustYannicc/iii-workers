// A real Codex writes a file with a sandboxed command, in a folder reached through a link and in the folder itself. Made-up model, no account.
// probe.mjs CODEX [ADAPTER]: through the app server, or through the ACP adapter's entry file
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import readline from 'node:readline'
const [CODEX, ADAPTER] = process.argv.slice(2), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const T = fs.mkdtempSync(path.join(fs.realpathSync(process.env.BASE ?? os.tmpdir()), 'linked-')), H = T + '/home', REAL = T + '/real', LINK = T + '/link'; for (const d of [H, REAL]) fs.mkdirSync(d); fs.symlinkSync(REAL, LINK)
let steps = [], outputs = []
const model = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)).on('end', () => { if (q.method !== 'POST') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{"data":[],"models":[]}') }
  const req = JSON.parse(b), form = req.text?.format?.schema, step = form ? null : steps.shift(); for (const i of req.input ?? []) if (i.type === 'function_call_output') outputs.push(typeof i.output === 'string' ? i.output : JSON.stringify(i.output))
  const names = (req.tools ?? []).map((t) => t.name), tool = names.includes('exec_command') ? ['exec_command', 'cmd'] : ['shell_command', 'command'], id = Math.random().toString(36).slice(2)
  const item = step ? { type: 'function_call', id: 'f' + id, call_id: 'c' + id, name: tool[0], status: 'completed', arguments: JSON.stringify({ [tool[1]]: step }) } : { type: 'message', id: 'm' + id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', annotations: [], text: form ? '{}' : 'done' }] }
  r.writeHead(200, { 'content-type': 'text/event-stream' }); const send = (type, o) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`); send('response.created', { response: { id: 'r' + id, status: 'in_progress', output: [] } }); send('response.output_item.done', { output_index: 0, item })
  send('response.completed', { response: { id: 'r' + id, status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }); r.end() }) })
await new Promise((r) => model.listen(0, '127.0.0.1', r))
fs.writeFileSync(H + '/config.toml', `model = "made-up"\nmodel_provider = "here"\nfeatures.plugins = false\n[model_providers.here]\nname = "Here"\nbase_url = "http://127.0.0.1:${model.address().port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`)
let bad = 0
fs.mkdirSync(T + '/files'); fs.symlinkSync(T + '/files', T + '/files-link')
for (const [what, cwd, also] of [['link', LINK], ['real', REAL], ...(ADAPTER ? [['real, files through a link', REAL, T + '/files-link'], ['real, files too', REAL, T + '/files']] : [])]) {
  const env = { PATH: process.env.PATH, HOME: H, CODEX_HOME: H, CODEX_PATH: CODEX, TMPDIR: os.tmpdir() }, c = spawn(...(ADAPTER ? [process.execPath, [ADAPTER]] : [CODEX, ['app-server']]), { cwd: REAL, env, stdio: ['pipe', 'pipe', 'ignore'] })
  let n = 0, ended; const open = new Map()
  readline.createInterface({ input: c.stdout }).on('line', (l) => { let m; try { m = JSON.parse(l) } catch { return } if (m.id !== undefined && !m.method) { open.get(m.id)?.(m); return void open.delete(m.id) } if (m.method === 'turn/completed') ended?.()
    if (m.id !== undefined && m.method) c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: /request_permission/.test(m.method) ? { outcome: { outcome: 'cancelled' } } : { decision: 'decline' } }) + '\n') })
  const call = (method, params) => new Promise((r) => { const id = ++n; open.set(id, r); c.stdin.write(JSON.stringify({ ...(ADAPTER && { jsonrpc: '2.0' }), id, method, params }) + '\n'); setTimeout(() => open.delete(id) && r({ error: { message: 'no answer to ' + method } }), 25000) })
  const file = 'from-' + what.replace(/\W+/g, '-') + '.txt'; steps = [`echo hi > ${file}`]; outputs = []; let said
  if (ADAPTER) { await call('initialize', { protocolVersion: 1, clientCapabilities: {} }); const s = await call('session/new', { cwd, mcpServers: [], ...(also && { additionalDirectories: [also] }) }); said = s.error?.message ?? (await call('session/prompt', { sessionId: s.result.sessionId, prompt: [{ type: 'text', text: 'write' }] })); said = said.error?.message ?? said.result?.stopReason ?? said }
  else { await call('initialize', { clientInfo: { name: 'iii', title: 'iii', version: '0' }, capabilities: { experimentalApi: true } }); c.stdin.write('{"method":"initialized"}\n'); const t = await call('thread/start', { cwd, sandbox: 'read-only', config: { 'sandbox_workspace_write.writable_roots': [] } }); const done = new Promise((r) => { ended = r; setTimeout(r, 25000) })
    const u = t.error ?? (await call('turn/start', { threadId: t.result.thread.id, input: [{ type: 'text', text: 'write', text_elements: [] }], approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } })); if (u.error ?? (t.error && u)) said = (u.error ?? u).message; else { await done; said = 'turn over' } }
  const wrote = fs.existsSync(path.join(REAL, file)); console.log(`${ADAPTER ? 'adapter' : 'app server'} | cwd ${what} | file written: ${wrote} | ${said} | ${(outputs.at(-1) ?? 'no output').replaceAll(T, 'T').replace(/\s+/g, ' ').slice(0, 260)}`); if (what === 'real' && !wrote) bad = 1
  c.kill('SIGKILL'); await sleep(200) }
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); process.exit(bad)
