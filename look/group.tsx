import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useGroupActions } from '@/components/chat/use-group-actions'
import { useSettleActions } from '@/components/chat/use-settle-actions'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { ConversationSidebar } from '@/components/sidebar/ConversationSidebar'
import { engine, grouping } from '@/components/sidebar/groups/list-test-kit'
import { PageSidebar } from '@/components/ui/PageChrome'
import { NO_PINNING } from '@/hooks/use-chat-pinning'
import { NO_SNOOZING } from '@/hooks/use-chat-placement'
import { BUILT_IN_HARNESS, setHarnessCatalogForTests } from '@/lib/harnesses'
import type { Conversation } from '@/types/chat'
import '@/index.css'

const query = new URLSearchParams(location.search), now = Date.now(), MIN = 60_000
document.documentElement.dataset.theme = query.get('theme') ?? 'dark'
document.documentElement.classList.toggle('dark', query.get('theme') !== 'light')
localStorage.setItem('iii-chat-grouping-chosen', '1')
localStorage.setItem('iii-chat-list-view', JSON.stringify({ kinds: ['user'], sort: 'activity', grouping: 'none', ...(query.has('compact') ? { rows: 'compact' } : {}) }))
setHarnessCatalogForTests({ default: 'iii', harnesses: [BUILT_IN_HARNESS] })
const group = (id: string, name: string, color: string, position: number) => ({ id, name, color, position, revision: 1 })
const colors = (query.get('colors') ?? 'blue,orange').split(',')
const [offline, docs] = [group('offline', 'Offline mode', colors[0], 1), group('docs', 'Docs', colors[1], 2)]
const chat = (id: string, title: string, minutes: number, extra: Partial<Conversation> = {}): Conversation => ({ id, title, model: 'anthropic::claude-opus-5-6', messages: [], status: 'done', createdAt: now - minutes * MIN, updatedAt: now - minutes * MIN, ...extra })
const initial = [
  chat('sync', 'Sync offline edits on reconnect', 4, { chatGroup: offline }),
  chat('banner', 'Say when the connection is gone', 9, { chatGroup: offline, status: 'working', statusReason: 'running tools', statusSince: { status: 'working', since: now - 3 * MIN, reasonSince: now - 3 * MIN } }),
  chat('ask', 'Decide how long edits are kept', 20, { chatGroup: offline, needsYou: 'question' }),
  chat('quick', 'Rewrite the quickstart guide', 30, { chatGroup: docs }),
  chat('old', 'Fix the broken links', 200, { chatGroup: docs }),
  chat('node', 'Upgrade to Node 24', 90),
]
engine.shown = initial
const none = () => {}, width = Number(query.get('width') ?? 274)
function List() {
  const [conversations, setAll] = useState(initial), [openId, open] = useState<string | null>('sync')
  engine.show = (next) => { engine.shown = next; setAll(next) }
  const groups = useGroupActions(grouping, conversations)
  const settle = useSettleActions({
    settling: { available: true, now: (id) => engine.shown.find((c) => c.id === id)?.settled, set: async (id, to) => { engine.show(engine.shown.map((c) => (c.id === id ? { ...c, settled: to ? { at: Date.now() } : undefined } : c))); return {} } },
    snoozing: NO_SNOOZING, pinning: NO_PINNING, conversations, openId, onLeave: (next) => open(next ?? null),
  })
  return (
    <div style={{ display: 'flex', height: '100vh' }}>
      <PageSidebar style={{ width }} narrow={width > 360}>
        <ConversationSidebar conversations={conversations} groups={groups} settle={settle} activeId={openId} narrow={width > 360} onSelect={open} onRename={none} onRemove={none} modelOptions={[{ id: 'anthropic::claude-opus-5-6', label: 'Opus 5.6' }] as never} />
      </PageSidebar>
    </div>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(<TooltipProvider><List /></TooltipProvider>)
