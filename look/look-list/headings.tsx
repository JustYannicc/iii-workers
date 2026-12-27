import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { ConversationSidebar } from '@/components/sidebar/ConversationSidebar'
import { conversationBadges } from '@/components/sidebar/conversation-badges'
import { PageSidebar } from '@/components/ui/PageChrome'
import type { ChatProject } from '@/lib/backend/projects'
import { setChatCapabilitiesForTests } from '@/lib/chat-capabilities'
import { BUILT_IN_HARNESS, setHarnessCatalogForTests } from '@/lib/harnesses'
import type { Conversation } from '@/types/chat'
import type { ChatGroup } from '@/lib/chat-groups'
import '@/index.css'

const NOW = Date.now()
const MIN = 60_000
const query = new URLSearchParams(location.search)
document.documentElement.dataset.theme = query.get('theme') ?? 'dark'
document.documentElement.classList.toggle('dark', query.get('theme') !== 'light')
localStorage.setItem('iii-chat-grouping-chosen', '1')
if (query.has('folded')) localStorage.setItem('iii-chat-groups-collapsed', JSON.stringify(['chat-project:orchard', 'chat-project:harbor', 'chat-project:garden', 'chat-project:fieldnotes', 'chat-group:trip', 'chat-group:tax']))
localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user'], sort: 'activity', grouping: query.get('by') ?? 'project', ...(query.get('rows') ? { rows: query.get('rows') } : {}) }))
const only = query.get('only') === 'iii'
setChatCapabilitiesForTests({ harnesses: true, needsYou: true })
setHarnessCatalogForTests({
  default: 'iii',
  harnesses: [BUILT_IN_HARNESS, ...[['claude-code', 'Claude Code'], ['codex', 'Codex']].map(([id, name]) => ({ ...BUILT_IN_HARNESS, id, name }))],
})
const project = (id: string, name: string, color: ChatProject['color']): ChatProject => ({ id, name, color, folders: [`/home/me/${id}`], created_at_ms: 0, updated_at_ms: 0 })
const long = 'Orchard and the long lane behind it'
const projects = [project('orchard', long, 'green'), project('garden', 'Garden planner', 'orange'), project('harbor-api', 'harbor-api', 'purple'), project('harbor', 'harbor', 'teal'), project('fieldnotes', 'fieldnotes', 'green')]
const since = (status: 'working' | 'done', minutes: number) => ({ status, since: NOW - minutes * MIN, reasonSince: NOW - minutes * MIN })
const link = (number: number, category: string) => ({ id: `pull_request:github.com/acme/harbor#${number}`, kind: 'pull_request', provider: 'github', host: 'github.com', scope: 'acme/harbor', key: `${number}`, label: `#${number}`, url: `https://github.com/acme/harbor/pull/${number}`, title: 'Offline sync', state: { category } })
const chat = (id: string, title: string, minutes: number, extra: Partial<Conversation> = {}): Conversation => ({ id, title, model: 'anthropic::claude-opus-5-6', messages: [], createdAt: NOW - minutes * MIN, updatedAt: NOW - minutes * MIN, ...(only ? { ...extra, harness: undefined, projectId: undefined } : extra) })
const group = (id: string, name: string, position: number): ChatGroup => ({ id, name, color: 'blue', position, revision: 1 })
const asks = { status: 'done', needsYou: 'input' } as const
const chats = [
  chat('o1', 'Choose a tree for the gate', 3, { projectId: 'orchard', ...asks }),
  chat('o2', 'Translate the picking guide', 5, { projectId: 'orchard' }),
  chat('h1', 'Order new ropes', 6, { projectId: 'harbor' }), chat('h2', 'Paint the pier', 7, { projectId: 'harbor' }), chat('h3', 'Shorten the ferry timetable', 8, { projectId: 'harbor' }),
  chat('h4', 'Check the tide table', 9, { projectId: 'harbor', ...asks }),
  chat('f1', 'Write up the walk', 9, { projectId: 'fieldnotes' }),
  chat('p1', 'Plan the beds', 9, { projectId: 'garden' }),
  chat('g1', 'Book the ferry', 9, { chatGroup: group('trip', 'Trip to the islands', 1), ...asks }),
  chat('g2', 'Sort the receipts', 9, { chatGroup: group('tax', 'Tax', 2) }),
]
const width = Number(query.get('width') ?? 220)
const none = () => {}
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div style={{ display: 'flex', height: '100vh' }}>
      <PageSidebar style={{ width }} narrow={width > 360}>
        <ConversationSidebar conversations={chats} activeId="f1" narrow={width > 360} chatProjects={projects} onSelect={none} onRename={none} onRemove={none} onMoveToProject={async () => {}} onNew={none} onCreateInProject={none} finishedUnseen={new Set()} badgesOf={conversationBadges} modelOptions={[{ id: 'anthropic::claude-opus-5-6', label: 'Opus 5.6' }] as never} />
      </PageSidebar>
    </div>
  </TooltipProvider>,
)
