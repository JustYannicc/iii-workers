// Sets up a sign-in provider with made-up people, and gets their tokens without a browser.
// Every password and key is new on each run.
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'

export const LISTENER = 'iii-listener' // the client of the listener under test
const OTHER = 'console' // another client of the same provider
const secret = () => randomBytes(18).toString('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PEOPLE = [['ada', 'Ada Example', 'ops'], ['bo', 'Bo Example', 'ops'], ['gil', 'Gil Example', 'guests']]

async function ask(method, url, { body, form, bearer } = {}) {
  const headers = { accept: 'application/json' }
  if (bearer) headers.authorization = `Bearer ${bearer}`
  if (body) headers['content-type'] = 'application/json'
  const send = () => fetch(url, { method, headers, body: form ? new URLSearchParams(form) : body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
  // A provider that still starts (503), or starts again (refused), has done nothing with the request.
  let answer
  for (const end = Date.now() + 180_000; ; await sleep(1500)) {
    try { answer = await send() } catch (error) { if (error.cause?.code === 'ECONNREFUSED' && Date.now() < end) continue; throw error }
    if (answer.status !== 503 || Date.now() > end) break
  }
  const text = await answer.text()
  if (!answer.ok) throw new Error(`${method} ${new URL(url).pathname}: ${answer.status} ${form ? '' : text.slice(0, 300)}`)
  return text && (answer.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : undefined
}

async function until(what, get, seconds) {
  let last
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1500)) {
    try { const got = await get(); if (got) return got } catch (error) { last = error }
  }
  throw new Error(`${what} did not come up: ${last?.message ?? 'nothing yet'}`)
}

async function keycloak() {
  const at = 'http://127.0.0.1:8080'
  const admin = () => ask('POST', `${at}/realms/master/protocol/openid-connect/token`, { form: { grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: process.env.ADMIN_PASSWORD } }).then((r) => r.access_token)
  await until('Keycloak', admin, 150)
  const passwords = Object.fromEntries(PEOPLE.map(([name]) => [name, secret()]))
  const groups = { name: 'groups', protocol: 'openid-connect', protocolMapper: 'oidc-group-membership-mapper', config: { 'claim.name': 'groups', 'full.path': 'false', 'id.token.claim': 'true', 'access.token.claim': 'true' } }
  // Its access tokens name the listener as audience too: the hardest ones to tell from ID tokens.
  const audience = { name: 'audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', config: { 'included.client.audience': LISTENER, 'access.token.claim': 'true', 'id.token.claim': 'false' } }
  const client = (clientId, ...protocolMappers) => ({ clientId, enabled: true, publicClient: true, standardFlowEnabled: false, directAccessGrantsEnabled: true, protocolMappers })
  await ask('POST', `${at}/admin/realms`, { bearer: await admin(), body: {
    realm: 'work', enabled: true, sslRequired: 'none',
    groups: [{ name: 'ops' }, { name: 'guests' }],
    clients: [client(LISTENER, groups, audience), client(OTHER, groups)],
    users: PEOPLE.map(([username, name, group]) => ({ username, enabled: true, email: `${username}@example.com`, emailVerified: true, firstName: name.split(' ')[0], lastName: 'Example', groups: [`/${group}`], credentials: [{ type: 'password', value: passwords[username], temporary: false }] })),
  } })
  const tokens = (person, client = LISTENER) => ask('POST', `${at}/realms/work/protocol/openid-connect/token`, { form: { grant_type: 'password', scope: 'openid', client_id: client, username: person, password: passwords[person] } })
  return {
    issuer: `${at}/realms/work`,
    id: async (person) => (await tokens(person)).id_token,
    refused: async () => [['the access token', (await tokens('ada')).access_token], ['the ID token for another client', (await tokens('ada', OTHER)).id_token]],
    // A new key, of another kind, that signs from now on.
    async rotate() {
      const bearer = await admin()
      const realm = await ask('GET', `${at}/admin/realms/work`, { bearer })
      await ask('POST', `${at}/admin/realms/work/components`, { bearer, body: { name: 'new-key', providerId: 'ecdsa-generated', providerType: 'org.keycloak.keys.KeyProvider', parentId: realm.id, config: { priority: ['200'], enabled: ['true'], active: ['true'], ecdsaEllipticCurveKey: ['P-256'] } } })
      const [found] = await ask('GET', `${at}/admin/realms/work/clients?clientId=${LISTENER}`, { bearer })
      await ask('PUT', `${at}/admin/realms/work/clients/${found.id}`, { bearer, body: { ...found, attributes: { ...found.attributes, 'id.token.signed.response.alg': 'ES256' } } })
    },
  }
}

async function authentik() {
  const at = 'http://127.0.0.1:9000'
  const api = (method, path, body) => ask(method, `${at}/api/v3/${path}`, { body, bearer: process.env.ADMIN_TOKEN })
  const first = (path, test = () => true) => async () => (await api('GET', path)).results.find(test)
  const authorization_flow = (await until('Authentik', first('flows/instances/?slug=default-provider-authorization-implicit-consent'), 300)).pk
  const invalidation_flow = (await until('its other flow', first('flows/instances/?slug=default-provider-invalidation-flow'), 120)).pk
  const signing_key = (await until('its key', first('crypto/certificatekeypairs/?has_key=true&page_size=100', (k) => k.name.startsWith('authentik')), 120)).pk
  const scopes = await until('its scopes', async () => {
    const all = (await api('GET', 'propertymappings/provider/scope/?page_size=100')).results.filter((s) => ['openid', 'email', 'profile'].includes(s.scope_name))
    return all.length === 3 && all.map((s) => s.pk)
  }, 120)
  const clients = {}
  for (const name of [LISTENER, OTHER]) {
    const provider = await api('POST', 'providers/oauth2/', { name, client_id: name, client_type: 'public', authorization_flow, invalidation_flow, signing_key, property_mappings: scopes, redirect_uris: [], grant_types: ['client_credentials', 'password', 'urn:ietf:params:oauth:grant-type:token-exchange'], include_claims_in_id_token: true })
    await api('POST', 'core/applications/', { name, slug: name, provider: provider.pk })
    clients[name] = provider.pk
  }
  const groups = {}
  for (const name of ['ops', 'guests']) groups[name] = (await api('POST', 'core/groups/', { name })).pk
  const passwords = {}
  for (const [username, name, group] of PEOPLE) {
    const user = await api('POST', 'core/users/', { username, name, email: `${username}@example.com`, is_active: true, groups: [groups[group]], path: 'users', type: 'internal' })
    await api('POST', 'core/tokens/', { identifier: `trial-${username}`, intent: 'app_password', user: user.pk })
    passwords[username] = (await api('GET', `core/tokens/trial-${username}/view_key/`)).key
  }
  const tokens = (person, client = LISTENER) => ask('POST', `${at}/application/o/token/`, { form: { grant_type: 'client_credentials', scope: 'openid email profile', client_id: client, username: person, password: passwords[person] } })
  return {
    issuer: `${at}/application/o/${LISTENER}/`,
    id: async (person) => (await tokens(person)).id_token,
    refused: async () => [['the access token', (await tokens('ada')).access_token], ['the ID token for another client', (await tokens('ada', OTHER)).id_token]],
    // An agent of Ada's exchanges a token of theirs for one with which it acts for them (RFC 8693).
    async exchanged() {
      await api('PATCH', `providers/oauth2/${clients[LISTENER]}/`, { jwt_federation_providers: [clients[OTHER]] })
      const make = `from authentik.core.models import Actor, Token, User
agent = Actor.objects.create(username="agent-of-ada", name="Agent of Ada", path="users", type="service_account", parent=User.objects.get(username="ada"), policy_behavior="mirror")
print("KEY=" + Token.objects.create(identifier="trial-agent", user=agent, intent="api").key)`
      const key = execFileSync('docker', ['exec', 'helper', 'ak', 'shell', '-c', make], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000 }).match(/KEY=(\S+)/)?.[1]
      if (!key) throw new Error('the agent was not made')
      const type = 'urn:ietf:params:oauth:token-type:access_token'
      return (await ask('POST', `${at}/application/o/token/`, { form: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', client_id: LISTENER, scope: 'openid profile', subject_token: (await tokens('ada', OTHER)).access_token, subject_token_type: type, requested_token_type: type, actor_token: key, actor_token_type: 'goauthentik.io/oauth/token-type/authentik_token' } })).access_token
    },
    async rotate() {
      const key = await api('POST', 'crypto/certificatekeypairs/generate/', { common_name: 'new-key', validity_days: 30, alg: 'ecdsa' })
      await api('PATCH', `providers/oauth2/${clients[LISTENER]}/`, { signing_key: key.pk })
    },
  }
}

// A stand-in, to try the script itself without a container.
async function made_up() {
  const issuer = 'http://127.0.0.1:49774/realms/work'
  const make = (kid, kind) => ({ kid, ...(kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' })), alg: kind === 'rsa' ? 'RS256' : 'ES256' })
  let key = make('one', 'rsa')
  createServer((q, r) => r.setHeader('content-type', 'application/json').end(JSON.stringify(q.url.endsWith('/certs')
    ? { keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: key.kid, use: 'sig', alg: key.alg }] }
    : { issuer, authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t`, jwks_uri: `${issuer}/certs`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256', 'ES256'] }))).listen(49774, '127.0.0.1').unref()
  const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url')
  const token = (person, more = {}) => {
    const now = Math.floor(Date.now() / 1000)
    const [, name, group] = PEOPLE.find(([p]) => p === person)
    const text = `${b64({ alg: key.alg, kid: key.kid, typ: 'JWT' })}.${b64({ iss: issuer, sub: `sub-${person}`, aud: LISTENER, iat: now, exp: now + 300, name, groups: [group], ...more })}`
    return `${text}.${sign('sha256', Buffer.from(text), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  }
  return { issuer, id: async (person) => token(person), refused: async () => [['the access token', token('ada', { typ: 'Bearer', scope: 'openid' })], ['the ID token for another client', token('ada', { aud: OTHER })]], async rotate() { key = make('two', 'ec') } }
}

export const providers = { keycloak, authentik, 'made-up': made_up }
