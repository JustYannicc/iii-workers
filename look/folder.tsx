import { createRoot } from 'react-dom/client'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import type { Conversation } from '@/types/chat'
import '@/index.css'
import { answers } from './client'
import { change, store } from './ctx'


const query = new URLSearchParams(location.search), now = Date.now(), MIN = 60_000
document.documentElement.dataset.theme = query.get('theme') ?? 'dark'
document.documentElement.classList.toggle('dark', query.get('theme') !== 'light')
localStorage.setItem('iii-chat-grouping-chosen', '1')
localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user'], sort: 'activity', grouping: 'project' }))
const project = (id: string, color: string, folder: string) => ({ id, name: id, color, folders: [folder], created_at_ms: 0, updated_at_ms: 0 })
answers['harness::projects::create'] = () => null
answers['harness::projects::list'] = () => ({ revision: 1, projects: [project('harbor', 'teal', '/home/me/harbor'), project('fieldnotes', 'green', '/home/me/fieldnotes'), project('gone', 'purple', '/home/me/gone')] })
answers['shell::workspace::validate'] = async ({ path }) => { await new Promise((r) => setTimeout(r, 200)); if (path.endsWith('gone')) throw new Error('that folder is not there'); return { path } }
answers['harness::folders::upsert'] = ({ path }) => ({ folder: { path, name: path.split('/').pop(), last_used_at: Date.now() } })
answers['harness::folders::list'] = () => ({ folders: [] })
answers['session::get'] = ({ session_id }) => { const c = live(session_id); return c ? { meta: { session_id, title: c.title, status: 'done', message_count: 2, metadata: { fs_scope: { root: c.workingDir } } } } : null }
const chat = (id: string, title: string, minutes: number, extra: Partial<Conversation> = {}): Conversation => ({ id, title, model: 'anthropic::claude-opus-5-6', messages: [], hydrated: true, started: true, status: 'done', createdAt: now - minutes * MIN, updatedAt: now - minutes * MIN, ...extra })
let chats = [
  chat('sync', 'Sync offline edits on reconnect', 4, { projectId: 'harbor', workingDir: '/home/me/harbor', messages: [
    { id: 'u1', role: 'user', content: 'Edits made offline are lost when the connection comes back. Find out why and fix it.', createdAt: now - 9 * MIN },
    { id: 'a1', role: 'assistant', content: 'The queue was cleared before the server had answered. It now keeps each edit until the server confirms it, and the new test fails without the change.', createdAt: now - 4 * MIN },
  ] as Conversation['messages'] }),
  chat('quick', 'Rewrite the quickstart guide', 30, { projectId: 'harbor', workingDir: '/home/me/harbor' }),
  chat('node', 'Upgrade to Node 24', 90, { projectId: 'fieldnotes', workingDir: '/home/me/fieldnotes', harness: 'codex' }),
]
let pins: string[] = []
const none = () => {}, put = (id: string, to: Partial<Conversation>) => { chats = chats.map((c) => (c.id === id ? { ...c, ...to } : c)); show() }
const live = (id: string) => chats.find((c) => c.id === id)
Object.assign(window, { chatNow: (id: string) => live(id) })
function show(id = store.value.activeId as string) {
  change({
    conversations: chats, activeId: id, active: live(id), select: (next: string) => show(next),
    pinning: { available: true, ids: pins, now: () => pins, set: async (one: string, to: unknown) => { pins = to ? [one, ...pins] : pins.filter((p) => p !== one); show(); return {} } },
    snoozing: { available: true, now: (one: string) => live(one)?.snoozed, set: async (one: string, to: { until?: number } | null) => { put(one, { snoozed: to ? { at: Date.now(), ...to } : undefined }); return {} } },
    settling: { available: true, now: (one: string) => live(one)?.settled, set: async (one: string, to: boolean) => { put(one, { settled: to ? { at: Date.now() } : undefined }); return {} } },
  })
}
change({
  conversationRecords: [], watchConversation: () => none, backend: { id: 'real' }, shellAvailable: true, shellLoading: false, moveToProject: async (id: string, to: string) => put(id, { projectId: to }), setWorkingDir: (id: string, dir: string) => put(id, { workingDir: dir }), appendMessage: (id: string, m: never) => put(id, { messages: [...(live(id)?.messages ?? []), m] }), updateMessage: none, harnessStatus: { present: true, loading: false }, getDraftText: none, getDraftAttachments: none, setDraftText: none, setDraftAttachments: none, setSystemPrompt: none, setAgentProfile: none, saveDetails: async () => {}, rename: none,
  modelOptions: [{ id: 'anthropic::claude-opus-5-6', label: 'Opus 5.6' }], presentProviders: [], catalogLoading: false, connectionState: 'connected', missingConversationIds: new Set(), conversationLoadErrors: new Map(),
  archivedConversations: { available: true, chats: [], below: [], hasMore: false, loading: false, failed: false, load: none, bringBack: none, set: async (id: string) => { chats = chats.filter((c) => c.id !== id); return { archived: true } } },
})
show('sync')
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><div style={{ display: 'flex', height: '100vh' }}><ChatPanel /></div></TooltipProvider>)
