import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { useSettleActions } from '@/components/chat/use-settle-actions'
import { ConversationSidebar } from '@/components/sidebar/ConversationSidebar'
import { SettledLine } from '@/components/sidebar/RowSettle'
import { NO_SNOOZING } from '@/hooks/use-chat-placement'
import { settleViews } from '@/lib/chat-settled'
import { conversationBadges } from '@/components/sidebar/conversation-badges'
import { PageSidebar } from '@/components/ui/PageChrome'
import type { ChatProject } from '@/lib/backend/projects'
import { setChatCapabilitiesForTests } from '@/lib/chat-capabilities'
import { BUILT_IN_HARNESS, setHarnessCatalogForTests } from '@/lib/harnesses'
import type { Conversation } from '@/types/chat'
import '@/index.css'

const NOW = Date.now()
const MIN = 60_000
const query = new URLSearchParams(location.search)
document.documentElement.dataset.theme = query.get('theme') ?? 'dark'
document.documentElement.classList.toggle('dark', query.get('theme') !== 'light')
localStorage.setItem('iii-chat-grouping-chosen', '1')
localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user'], sort: 'activity', grouping: query.get('by') ?? 'none', ...(query.get('rows') ? { rows: query.get('rows') } : {}) }))
const only = query.get('only') === 'iii'
setChatCapabilitiesForTests({ harnesses: true, needsYou: true })
setHarnessCatalogForTests({
  default: 'iii',
  harnesses: [BUILT_IN_HARNESS, ...[['claude-code', 'Claude Code'], ['codex', 'Codex']].map(([id, name]) => ({ ...BUILT_IN_HARNESS, id, name }))],
})
const project = (id: string, name: string, color: ChatProject['color']): ChatProject => ({ id, name, color, folders: [`/home/me/${id}`], created_at_ms: 0, updated_at_ms: 0 })
const projects = [project('harbor-api', 'harbor-api', 'purple'), project('harbor', 'harbor', 'teal'), project('fieldnotes', 'fieldnotes', 'green')]
const since = (status: 'working' | 'done', minutes: number) => ({ status, since: NOW - minutes * MIN, reasonSince: NOW - minutes * MIN })
const link = (number: number, category: string) => ({ id: `pull_request:github.com/acme/harbor#${number}`, kind: 'pull_request', provider: 'github', host: 'github.com', scope: 'acme/harbor', key: `${number}`, label: `#${number}`, url: `https://github.com/acme/harbor/pull/${number}`, title: 'Offline sync', state: { category } })
const chat = (id: string, title: string, minutes: number, extra: Partial<Conversation> = {}): Conversation => ({ id, title, model: 'anthropic::claude-opus-5-6', messages: [], createdAt: NOW - minutes * MIN, updatedAt: NOW - minutes * MIN, ...(only ? { ...extra, harness: undefined, projectId: undefined } : extra) })
const chats = [
  chat('write', 'Write the release notes for the offline update', 1, { status: 'working', statusReason: 'running tools', statusSince: since('working', 3) }),
  chat('rate', 'Rate limit the public search endpoint', 2, { projectId: 'harbor-api', harness: 'codex', status: 'working', needsYou: 'approval' }),
  chat('phone', 'Run the iPhone tests once the Mac is awake', 4, { projectId: 'harbor', harness: 'claude-code', status: 'done', needsYou: 'action', waitingOn: { observers: 1, labels: ['the Mac answers'] } }),
  chat('remind', 'Remind me when the checks are through', 9, { status: 'done', waitingOn: { observers: 1, labels: ['checks finish'] }, statusSince: since('done', 9) }),
  chat('sync', 'Sync offline edits on reconnect', 24, { projectId: 'harbor', harness: 'claude-code', status: 'done', sessionMetadata: { linked_items: [link(482, 'open')] } }),
  chat('compare', 'Compare the retry policies of every queue worker and write down which ones drop messages', 41, { projectId: 'harbor-api', status: 'working', statusReason: 'running tools', statusSince: since('working', 12) }),
  chat('quick', 'Rewrite the quickstart guide', 60, { projectId: 'fieldnotes', harness: 'codex', status: 'done' }),
  chat('node', 'Upgrade to Node 24', 130, { projectId: 'harbor-api', harness: 'claude-code', status: 'done' }),
]
const settledAt = (minutes: number) => ({ settled: { at: NOW - minutes * MIN } })
chats.push(
  chat('dark', 'Dark mode for the settings page', 300, { projectId: 'fieldnotes', harness: 'claude-code', status: 'done', ...settledAt(100) }),
  chat('flaky', 'Find out why the upload test is flaky', 500, { projectId: 'harbor', status: 'done', ...settledAt(30) }),
  chat('asks', 'Pick a name for the new queue', 600, { projectId: 'harbor-api', status: 'done', needsYou: 'question', ...settledAt(20) }),
)
const width = Number(query.get('width') ?? 274)
const none = () => {}
function List() {
  const [conversations, show] = useState(chats)
  // Read live, as the console's own store is.
  const live = useRef(chats)
  const setConversations = (change: (all: Conversation[]) => Conversation[]) => {
    live.current = change(live.current)
    show(live.current)
  }
  const [openId, setOpenId] = useState<string | null>('sync')
  const settle = useSettleActions({
    settling: {
      available: query.get('without') === null,
      set: async (id, to) => {
        setConversations((all) => all.map((c) => (c.id === id ? { ...c, settled: to ? { at: Date.now() } : undefined } : c)))
        return {}
      },
      now: (id) => live.current.find((c) => c.id === id)?.settled,
    },
    snoozing: NO_SNOOZING,
    conversations,
    openId,
    onLeave: (next) => setOpenId(next ?? null),
  })
  const openChat = conversations.find((c) => c.id === openId)
  const view = openChat ? settleViews(conversations, new Set())(openChat) : { state: 'open' as const }
  return (
    <div style={{ display: 'flex', height: '100vh' }}>
      <PageSidebar style={{ width }} narrow={width > 360}>
        <ConversationSidebar conversations={conversations} settle={settle} activeId={openId} narrow={width > 360} chatProjects={projects} onSelect={setOpenId} onRename={none} onRemove={none} onMoveToProject={async () => {}} badgesOf={conversationBadges} modelOptions={[{ id: 'anthropic::claude-opus-5-6', label: 'Opus 5.6' }] as never} />
      </PageSidebar>
      {width > 360 ? null : <div data-open-chat={openId} style={{ padding: 24, width: 320 }}>{view.state !== 'open' && openId ? <SettledLine state={view.state} onReopen={() => settle.reopen([openId])} /> : null}</div>}
    </div>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><List /></TooltipProvider>)
