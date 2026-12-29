import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { ConversationSidebar } from '@/components/sidebar/ConversationSidebar'
import { conversationBadges } from '@/components/sidebar/conversation-badges'
import { PageSidebar } from '@/components/ui/PageChrome'
import { setChatCapabilitiesForTests } from '@/lib/chat-capabilities'
import { noteChecks } from '@/lib/known-checks'
import type { Conversation } from '@/types/chat'
import '@/index.css'

const query = new URLSearchParams(location.search)
const theme = query.get('theme') ?? 'dark'
document.documentElement.dataset.theme = theme
document.documentElement.classList.toggle('dark', theme === 'dark')
localStorage.setItem('iii-chat-grouping-chosen', '1')
localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user'], sort: 'activity', grouping: 'none', ...(query.get('rows') ? { rows: query.get('rows') } : {}) }))
setChatCapabilitiesForTests({ harnesses: true, needsYou: true })
const NOW = Date.now()
const all = (passed: number, failed: number, running: number) => ({ total: passed + failed + running, passed, failed, running })
const pull = (number: number, checks?: object, provider = 'github', category = 'open') => ({
  id: `pull_request:${provider}.com/acme/harbor#${number}`, kind: 'pull_request', provider, host: `${provider}.com`, scope: 'acme/harbor',
  key: `${number}`, label: provider === 'gitlab' ? `!${number}` : `#${number}`, url: `https://${provider}.com/acme/harbor/pull/${number}`, title: `Offline sync ${number}`, state: { category }, checks,
})
const ticket = (key: string) => ({ id: `issue:acme.example/shop#${key}`, kind: 'issue', provider: 'jira', host: 'acme.example', scope: 'SHOP', key, label: key, url: `https://acme.example/browse/${key}`, title: `Ticket ${key}`, state: { category: 'open' } })
const chat = (id: string, title: string, items: object[]): Conversation => ({ id, title, model: 'anthropic::claude-opus-5-6', messages: [], createdAt: NOW - 60_000, updatedAt: NOW - 60_000, status: 'done', ...(items.length > 0 ? { sessionMetadata: { linked_items: items } } : {}) })
const chats = [
  chat('running', 'Checks run now', [pull(18642)]),
  chat('failed', 'Two checks failed', [pull(482)]),
  chat('passed', 'All checks passed', [pull(483)]),
  chat('old', 'Ran when last read, GitLab', [pull(12, all(13, 0, 9), 'gitlab')]),
  chat('both', 'One failed, one ran once', [pull(484), pull(13, all(13, 0, 9), 'gitlab')]),
  chat('ticket', 'With a ticket beside it', [pull(18643), ticket('SHOP-1204')]),
  chat('merged', 'Merged, so no checks', [pull(485, all(5, 0, 0), 'github', 'merged')]),
  chat('none', 'No pull request at all', []),
]
const note = (number: number, counts: ReturnType<typeof all>) => noteChecks({ repo: 'acme/harbor', number }, counts)
note(18642, all(13, 0, 9)); note(18643, all(13, 0, 9)); note(482, all(20, 2, 0)); note(483, all(22, 0, 0)); note(484, all(4, 1, 0))
const width = Number(query.get('width') ?? 274)
const none = () => {}
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div style={{ display: 'flex', height: '100vh' }}>
      <PageSidebar style={{ width }} narrow={width > 360}>
        <ConversationSidebar conversations={chats} activeId="failed" narrow={width > 360} onSelect={none} onRename={none} onRemove={none} badgesOf={conversationBadges} modelOptions={[{ id: 'anthropic::claude-opus-5-6', label: 'Opus 5.6' }] as never} />
      </PageSidebar>
    </div>
  </TooltipProvider>,
)
