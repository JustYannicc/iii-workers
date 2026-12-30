// The page's own guard against a real engine, the released session manager and the released ide worker.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Host } from '@iii-dev/console-ui'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { registerWorker } from '../../../ade/web/node_modules/iii-browser-sdk'
import { refuseUnderAgents } from '../src/page/working-chats'

const sdk = registerWorker('ws://127.0.0.1:27630')
const asked: unknown[] = []
const call = (function_id: string, payload: unknown, options?: { timeoutMs?: number }) => {
  if (function_id === 'session::list') asked.push(payload)
  return sdk.call({ function_id, payload, timeoutMs: options?.timeoutMs ?? 30_000 }) as Promise<any>
}
const host = { iii: { call } } as unknown as Host
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
const chat = async (title: string, root: string, status: string) => {
  const { session_id } = await call('session::create', { title, kind: 'user', metadata: { surface: 'console', fs_scope: { root } } })
  if (status !== 'idle') await call('session::set-status', { session_id, status })
  return session_id as string
}
const to = (session_id: string, status: string) => call('session::set-status', { session_id, status })
let repo: string
let dir: string

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(homedir(), 'real-')))
  repo = join(dir, 'shop')
  mkdirSync(join(repo, 'api'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one')
  symlinkSync(repo, join(dir, 'link'))
  writeFileSync(join(dir, 'a-file'), '')
}, 60_000)
afterAll(() => sdk.shutdown?.())

it('refuses under a working chat, by the real status filter and the real metadata', async () => {
  await chat('Not at work', repo, 'idle')
  await chat('Finished', repo, 'done')
  await expect(refuseUnderAgents(host, repo)).resolves.toBeUndefined()
  const id = await chat('Fix the login', join(repo, 'api'), 'working')
  await expect(refuseUnderAgents(host, repo)).rejects.toThrow('“Fix the login” is working in shop')
  await to(id, 'done')
  await expect(refuseUnderAgents(host, repo)).resolves.toBeUndefined()
}, 60_000)

it('counts where a link leads, as the real worker says it', async () => {
  const id = await chat('Behind a link', join(dir, 'link', 'api'), 'working')
  await expect(refuseUnderAgents(host, repo)).rejects.toThrow('“Behind a link” is working in shop')
  await to(id, 'done')
}, 60_000)

it('goes on when the worker says that there is no such folder', async () => {
  const ids = [await chat('Gone', join(dir, 'gone'), 'working'), await chat('A file', join(dir, 'a-file'), 'working')]
  await expect(refuseUnderAgents(host, repo)).resolves.toBeUndefined()
  for (const id of ids) await to(id, 'done')
}, 60_000)

it('reads every page of a long list', async () => {
  // The one that counts is the oldest, so the last in the list.
  const first = await chat('The oldest one', repo, 'working')
  for (let i = 0; i < 230; i += 1) await chat(`Elsewhere ${i}`, dir, 'working')
  asked.length = 0
  await expect(refuseUnderAgents(host, repo)).rejects.toThrow('“The oldest one” is working in shop')
  console.log('pages asked for:', asked.length)
  expect(asked.length).toBeGreaterThan(1)
  await to(first, 'done')
  await expect(refuseUnderAgents(host, repo)).resolves.toBeUndefined()
}, 120_000)
