import { createRoot } from 'react-dom/client'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import type { Conversation } from '@/types/chat'
import '@/index.css'
import { change, store } from './ctx'

const query = new URLSearchParams(location.search), now = Date.now(), MIN = 60_000
document.documentElement.dataset.theme = query.get('theme') ?? 'dark'
document.documentElement.classList.toggle('dark', query.get('theme') !== 'light')
localStorage.setItem('iii-chat-grouping-chosen', '1')
const chat = (id: string, title: string, minutes: number, extra: Partial<Conversation> = {}): Conversation => ({ id, title, model: 'anthropic::claude-opus-5-6', messages: [], hydrated: true, started: true, status: 'done', createdAt: now - minutes * MIN, updatedAt: now - minutes * MIN, ...extra })
const long = query.has('long')
let chats = [
  chat('sync', long ? 'Compare the retry policies of every queue worker and write down which ones drop messages when they restart' : 'Sync offline edits on reconnect', 4, { messages: [
    { id: 'u1', role: 'user', content: 'Edits made offline are lost when the connection comes back. Find out why and fix it.', createdAt: now - 9 * MIN },
    { id: 'a1', role: 'assistant', content: 'The queue was cleared before the server had answered. It now keeps each edit until the server confirms it, and the new test fails without the change.', createdAt: now - 4 * MIN },
  ] as Conversation['messages'] }),
  chat('quick', 'Rewrite the quickstart guide', 30),
  chat('node', 'Upgrade to Node 24', 90),
]
let pins: string[] = []
const none = () => {}, put = (id: string, to: Partial<Conversation>) => { chats = chats.map((c) => (c.id === id ? { ...c, ...to } : c)); show() }
const live = (id: string) => chats.find((c) => c.id === id)
function show(id = store.value.activeId as string) {
  change({
    conversations: chats, activeId: id, active: live(id), select: (next: string) => show(next),
    pinning: { available: true, ids: pins, now: () => pins, set: async (one: string, to: unknown) => { pins = to ? [one, ...pins] : pins.filter((p) => p !== one); show(); return {} } },
    snoozing: { available: true, now: (one: string) => live(one)?.snoozed, set: async (one: string, to: { until?: number } | null) => { put(one, { snoozed: to ? { at: Date.now(), ...to } : undefined }); return {} } },
    settling: { available: true, now: (one: string) => live(one)?.settled, set: async (one: string, to: boolean) => { put(one, { settled: to ? { at: Date.now() } : undefined }); return {} } },
  })
}
change({
  conversationRecords: [], watchConversation: () => none, backend: { id: 'mock' }, harnessStatus: { present: true, loading: false }, getDraftText: none, getDraftAttachments: none, setDraftText: none, setDraftAttachments: none, setSystemPrompt: none, setAgentProfile: none, saveDetails: async () => {}, rename: none,
  modelOptions: [{ id: 'anthropic::claude-opus-5-6', label: 'Opus 5.6' }], presentProviders: [], catalogLoading: false, connectionState: 'connected', missingConversationIds: new Set(), conversationLoadErrors: new Map(),
  archivedConversations: { available: true, chats: [], below: [], hasMore: false, loading: false, failed: false, load: none, bringBack: none, set: async (id: string) => { chats = chats.filter((c) => c.id !== id); return { archived: true } } },
})
show('sync')
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div style={{ display: 'flex', height: '100vh' }}><ChatPanel /></div></TooltipProvider>)
