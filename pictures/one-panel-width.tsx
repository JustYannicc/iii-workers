import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef } from 'react'
import { WorkspacePanes } from '../src/App'
import { Message } from '../src/components/chat/Message'
import { PageHeader, PageShell } from '../src/components/ui/PageChrome'
import type { UseWorkspaceTabsReturn } from '../src/hooks/use-workspace-tabs'
import { DEFAULT_APPEARANCE, writeAppearance } from '../src/lib/appearance-prefs'
import type { ChatPanels } from '../src/lib/chat-panels'
import { projectTab } from '../src/lib/chat-panels-view'
import { ConversationsProvider } from '../src/lib/conversations-context'
import { saveEdgeAddDiscovered } from '../src/lib/storage'
import { registerExtPage } from '../src/lib/ui-slots'
import { AppearanceRows } from '../src/pages/Configuration/tabs/AppearanceRows'
import type { Message as MessageType } from '../src/types/chat'
import { offer, reply, Rows, says } from './base'

/*
 * Real: the columns with their divider (WorkspacePanes) and their widths (projectTab).
 * Drawn here: what is in them. The chat's own column needs an engine, so its messages stand in a page of the scene.
 * 35 and 60 %, not 30: a column is at least 280 px wide, more than 30 % of an 860 px window.
 * On a phone one panel fills the screen, so `off` and `on` look the same at 360 px.
 */
const SHARE = 0.45
const CHATS = [
  { id: 'checkout', title: 'Fix the checkout', size: 0.35, address: 'acme.example/checkout', messages: [says('The total is wrong when I add a voucher.'), reply('Fixed: the voucher now comes off before tax. The page beside us shows it.')] },
  { id: 'pricing', title: 'New pricing page', size: 0.6, address: 'acme.example/pricing', messages: [says('Put the yearly prices first.'), reply('Done. Yearly is first, monthly is one click away.')] },
]
type PictureChat = (typeof CHATS)[number]
const chatOf = (paneId: string) => CHATS.find((chat) => paneId.endsWith(chat.id)) as PictureChat
const stored: ChatPanels = Object.fromEntries(
  CHATS.map(({ id, size }) => [id, { at: 1, panels: [{ id: `browser-${id}`, screen: 'ext:browser', size, side: 'right' as const }] }]),
)

registerExtPage({
  id: 'picture-chat', title: 'Chat', scope: 'picture', path: 'picture/chat.js',
  render: ({ paneId }) => (
    <PageShell>
      <PageHeader title={chatOf(paneId).title} />
      <section className="conversation-transcript @container min-h-0 flex-1 overflow-hidden p-4">
        <div className="chat-message-stack mx-auto flex flex-col gap-y-6">
          {(chatOf(paneId).messages as unknown as MessageType[]).map((message) => <div key={message.id}><Message message={message} /></div>)}
        </div>
      </section>
    </PageShell>
  ),
})
registerExtPage({
  id: 'browser', title: 'Browser', scope: 'browser', path: 'browser/page.js', belongsTo: 'chat',
  render: ({ paneId }) => (
    <PageShell>
      <PageHeader title="Browser" />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <div className="truncate rounded-md bg-muted px-3 py-1.5 text-xs text-muted-foreground">{chatOf(paneId).address}</div>
        <div className="h-5 w-2/5 rounded-sm bg-muted" />
        <div className="grid flex-1 grid-cols-2 gap-3"><div className="rounded-md bg-muted" /><div className="rounded-md bg-muted" /></div>
      </div>
    </PageShell>
  ),
})
saveEdgeAddDiscovered() // The first-run hint at the edges would move in the picture.

function Workspace({ chat, share }: { chat: PictureChat; share?: number }) {
  const commandsRef = useRef(null)
  const pane = `chat-${chat.id}`
  const drawn = projectTab({ id: `tab-${chat.id}`, columns: 1, screens: ['chat'], paneIds: [pane] }, stored, [{ paneId: pane, chatId: chat.id }], share)
  const activeTab = { ...drawn, screens: drawn.screens.map((screen) => (screen === 'chat' ? 'ext:picture-chat' : screen)) }
  // `pending`: the two workspaces don't take the focus from each other.
  const workspace = { activeTab, activeTabId: activeTab.id, tabs: [activeTab], layoutSource: 'pending' } as unknown as UseWorkspaceTabsReturn
  return (
    <div>
      <p className="border-b border-edge px-3 py-2 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{chat.title}</span>, its panel was set to {chat.size * 100} %
      </p>
      <div className="flex h-72">
        <WorkspacePanes
          workspace={workspace} commandsRef={commandsRef} mobilePanelIndex={1} onMobilePanelIndexChange={() => {}}
          onPaneInteraction={() => {}} onRequestClosePanes={() => {}} onRequestClosePaneTab={() => {}}
        />
      </div>
    </div>
  )
}

const client = new QueryClient()
const chats = (share?: number) => (
  <QueryClientProvider client={client}>
    <ConversationsProvider>
      <div className="flex flex-col gap-4 bg-background pb-2">{CHATS.map((chat) => <Workspace key={chat.id} chat={chat} share={share} />)}</div>
    </ConversationsProvider>
  </QueryClientProvider>
)
offer({
  off: () => (writeAppearance(DEFAULT_APPEARANCE), chats()),
  on: () => (writeAppearance({ sharedPanelWidth: true, panelShare: SHARE }), chats(SHARE)),
  settings: () => (writeAppearance({ sharedPanelWidth: true }), <Rows><AppearanceRows /></Rows>),
})
