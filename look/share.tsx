import { createRoot } from 'react-dom/client'
import { MessageList } from '../src/components/chat/MessageList'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import type { Message } from '../src/types/chat'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
const at = new Date(2026, 11, 27, 9, 41).getTime()
const messages: Message[] = [
  { id: 'u1', role: 'user', content: 'Which train gets me to the workshop before nine?', createdAt: at },
  { id: 'a1', role: 'assistant', content: 'Take the **07:12**. It arrives at 08:34, ten minutes on foot from the workshop.\n\n- The 07:42 arrives at 09:04, too late.\n- The 06:42 works too, with a change on the way.\n\nThe 07:12 leaves from platform 4.', createdAt: at + 4000 },
]
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider><div className="flex h-dvh flex-col"><MessageList messages={messages} /></div></TooltipProvider>,
)
