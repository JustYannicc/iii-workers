// A made-up MCP server on loopback that wants a sign-in once it is locked. node fake-mcp.mjs PORT
// POST /lock and /unlock are the test's. /authorize answers where the browser would end instead of sending it there.
import { createServer } from 'node:http'
const port = Number(process.argv[2]), origin = `http://127.0.0.1:${port}`
let locked = false, token = null
createServer(async (req, res) => {
  const url = new URL(req.url, origin); let raw = ''; for await (const part of req) raw += part
  const json = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body === undefined ? '' : JSON.stringify(body)) }
  console.log(req.method, url.pathname, locked)
  if (url.pathname === '/lock') { locked = true; token = null; return json(200, {}) }
  if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] })
  if (url.pathname.startsWith('/.well-known/')) return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
  if (url.pathname === '/register') return json(201, { ...JSON.parse(raw), client_id: 'made-up-client' })
  if (url.pathname === '/authorize') { const to = new URL(url.searchParams.get('redirect_uri')); to.searchParams.set('code', 'made-up-code'); to.searchParams.set('state', url.searchParams.get('state')); to.searchParams.set('iss', origin); return json(200, { ends_on: to.href }) }
  // A lock ends the session for good: else the client renews it by itself and nobody has to sign in.
  if (url.pathname === '/token' && new URLSearchParams(raw).get('grant_type') === 'refresh_token') return json(400, { error: 'invalid_grant' })
  if (url.pathname === '/token') { token = `made-up-${Date.now()}`; return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, refresh_token: 'made-up-refresh' }) }
  if (url.pathname !== '/mcp') return json(404, {})
  if (locked && req.headers.authorization !== `Bearer ${token}`) return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` })
  if (req.method !== 'POST') return json(405, {})
  const { id, method, params } = JSON.parse(raw)
  const ok = (result) => json(200, { jsonrpc: '2.0', id, result })
  if (id === undefined) return json(202)
  if (method === 'initialize') return ok({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'orchard', version: '1.0.0' } })
  if (method === 'tools/list') return ok({ tools: [{ name: 'count', description: 'Count the pears', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] })
  if (method === 'tools/call') return ok({ content: [{ type: 'text', text: '12 pears' }] })
  json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'no such method' } })
}).listen(port, '127.0.0.1')
