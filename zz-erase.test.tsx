// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getIiiClient } from '@/lib/iii-client'
import { fetchTranscriptTail, listSessions, setSessionDraft } from '@/lib/sessions/api'
import { type ConversationsApi, useConversations } from './use-conversations'

vi.mock('@/lib/iii-client', () => ({ getIiiClient: vi.fn() }))
vi.mock('@/lib/sessions/api', async (original) => ({
  ...(await original<typeof import('@/lib/sessions/api')>()),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  fetchTranscriptTail: vi.fn(),
  setSessionDraft: vi.fn(),
}))
vi.mock('@/lib/sessions/events', () => ({
  subscribeSessionDirectory: () => () => {},
  subscribeSessionTranscript: () => () => {},
}))
let api: ConversationsApi
let root: Root
function Probe() {
  api = useConversations(undefined, false, true)
  return null
}
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.mocked(getIiiClient).mockResolvedValue({
    call: async () => null,
    on: () => () => {},
    observe: () => () => {},
    addConnectionStateListener: (l: (state: string) => void) => { l('connected'); return () => {} },
  } as never)
  vi.mocked(listSessions).mockResolvedValue([
    { session_id: 's-1', title: 'Chat', status: 'idle', created_at: 1, updated_at: 2, metadata: {} },
  ] as never)
  vi.mocked(fetchTranscriptTail).mockResolvedValue({ items: [], hasMore: false })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<Probe />))
  await pass(0)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it.each([['answers at once', 0], ['takes 2 seconds', 2_000]])('erased words are erased in the session too, when its save %s', async (_, ms) => {
  let kept: string | null = null
  vi.mocked(setSessionDraft).mockReset().mockImplementation((async (_id: string, text: string | null) => {
    if (ms) await new Promise((done) => setTimeout(done, ms))
    kept = text
    return {}
  }) as never)
  await act(async () => api.setDraftText('s-1', 'one'))
  await pass(600)
  await pass(ms + 100)
  await act(async () => api.setDraftText('s-1', ''))
  await pass(600)
  await pass(ms + 100)
  expect(kept).toBeNull()
  // The words are written, their save goes out, and they are erased again.
  await act(async () => api.setDraftText('s-1', 'Review my changes'))
  await pass(600)
  await act(async () => api.setDraftText('s-1', ''))
  await pass(600)
  await pass(3 * ms + 1_000)
  expect(kept).toBeNull()
})
