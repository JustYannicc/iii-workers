import { createRoot } from 'react-dom/client'
import { Composer } from '../src/components/chat/Composer'
import { MessageList } from '../src/components/chat/MessageList'
import { SharedInStrip } from '../src/components/chat/SharedInStrip'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { loadSharedIn } from '../src/lib/shared-in'
import type { Message } from '../src/types/chat'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
// The page is on http here, where a browser has no caches: made-up ones with two shares.
const root = new URL('./share/', document.baseURI).href
const entries = new Map<string, Response>([
  [`${root}1-a`, new Response(JSON.stringify({ title: '', text: 'The timetable from the station', url: '', files: [{ name: 'timetable.png', type: 'image/png' }] }))],
  [`${root}1-a/0`, new Response('pixels')],
  [`${root}2-b`, new Response(JSON.stringify({ title: 'Getting to the workshop', text: '', url: 'https://example.com/directions', files: [] }))],
])
const cache = { keys: async () => [...entries.keys()].map((url) => ({ url })), match: async (url: string) => entries.get(url)?.clone(), put: async (url: string, r: Response) => { entries.set(url, r) }, delete: async (url: string) => entries.delete(url) }
Object.defineProperty(window, 'caches', { value: { has: async () => true, open: async () => cache } })
const at = new Date(2026, 11, 27, 9, 41).getTime()
const messages: Message[] = [
  { id: 'u1', role: 'user', content: 'Which train gets me to the workshop before nine?', createdAt: at },
  { id: 'a1', role: 'assistant', content: 'Send me the timetable and the address, and I look it up.', createdAt: at + 4000 },
]
const nothing = () => {}
await loadSharedIn()
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div className="flex h-dvh flex-col">
      <MessageList messages={messages} />
      <footer className="px-3 pb-3">
        <SharedInStrip composerId="box" />
        <Composer composerId="box" sessionId="chat" model="made-up::model" modelOptions={[]} permissionMode="manual" thinkingLevel="default" onModelChange={nothing} onThinkingLevelChange={nothing} onPermissionModeChange={nothing} onSubmit={nothing} />
      </footer>
    </div>
  </TooltipProvider>,
)
