import { createRoot } from 'react-dom/client'
import { LexicalShell } from '../src/components/chat/LexicalShell'
import { MessageList } from '../src/components/chat/MessageList'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import type { Message } from '../src/types/chat'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
const messages: Message[] = Array.from({ length: 30 }, (_, i) =>
  i % 2 === 0
    ? { id: `u${i}`, role: 'user', content: `Question ${i}`, createdAt: i }
    : { id: `a${i}`, role: 'assistant', content: `Answer ${i}. ${'Some words to read back. '.repeat(12)}`, createdAt: i },
)
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div className="flex h-dvh flex-col">
      <MessageList messages={messages} />
      <div className="border-t border-edge p-4">
        <LexicalShell clearToken={0} onChange={() => {}} onSubmit={() => {}} placeholder="Message" />
      </div>
    </div>
  </TooltipProvider>,
)
