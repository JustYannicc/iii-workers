import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CustomSnoozeDialogHost } from '../src/components/chat/CustomSnoozeDialog'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { ConversationSidebar } from '../src/components/sidebar/ConversationSidebar'
import { RowSwipeSettings } from '../src/components/sidebar/row-swipe/RowSwipeSettings'
import { SettingsList } from '../src/components/ui/Settings'
import type { Conversation } from '../src/types/chat'
import '../src/index.css'
const now = Date.now()
const titles = ['Plan the workshop in May', 'Which train gets me there before nine', 'Tidy the photo folder', 'Compare the two flats', 'Write to the caterer', 'A recipe for twelve people', 'Fix the garden light', 'Sort the invoices of spring', 'Learn ten words of Danish', 'A present for the neighbours', 'Move the backup', 'Read the lease again', 'Book the big room', 'What to pack', 'Old notes about the boat', 'Paint for the fence']
const start: Conversation[] = titles.map((title, n) => ({ id: `chat-${n}`, title, model: null, messages: [], createdAt: now - n * 3_600_000, updatedAt: now - n * 3_600_000 }))
if (new URLSearchParams(location.search).has('settings')) document.documentElement.dataset.theme = 'light'
window.opened = []
function List() {
  const [chats, setChats] = useState(start)
  const put = (ids: readonly string[], snoozed: Conversation['snoozed']) => setChats((all) => all.map((c) => (ids.includes(c.id) ? { ...c, snoozed } : c)))
  return (
    <ConversationSidebar narrow conversations={chats} activeId="chat-1" snooze={{ available: true, snooze: (ids, to) => put(ids, { at: Date.now(), ...to }), wake: (ids) => put(ids, undefined) }}
      onSelect={(id) => window.opened.push(id)} onRename={() => {}} onRemove={() => {}} />
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <CustomSnoozeDialogHost />
    {new URLSearchParams(location.search).has('settings') ? <div className="p-4"><SettingsList><RowSwipeSettings /></SettingsList></div> : null}
    <div className="flex h-dvh flex-col"><List /></div>
  </TooltipProvider>,
)
