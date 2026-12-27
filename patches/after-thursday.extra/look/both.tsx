import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RichComposerFromProps } from '../src/components/chat/composer/tiptap/like-classic/props.fixture'
import { Composer as Classic } from '../src/components/chat/Composer'
import { MessageList } from '../src/components/chat/MessageList'
import { useVisualViewportFit } from '../src/hooks/use-visual-viewport-fit'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import type { Message } from '../src/types/chat'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
const Composer = location.search === '?rich' ? RichComposerFromProps : Classic
const w = window as unknown as { sent: string[]; loading: (on: boolean) => void }
w.sent = []
const at = new Date(2026, 11, 27, 9, 41).getTime()
const messages: Message[] = Array.from({ length: 40 }, (_, i) =>
  i % 2 === 0
    ? { id: `u${i}`, role: 'user', content: i === 38 ? 'Which train gets me to the workshop before nine?' : `Question ${i}`, createdAt: at + i }
    : { id: `a${i}`, role: 'assistant', content: i === 39 ? 'Take the **07:12**. It arrives at 08:34, ten minutes on foot from the workshop.\n\n- The 07:42 arrives at 09:04, too late.\n- The 06:42 works too, with a change on the way.' : `Answer ${i}. ${'Some words to read back. '.repeat(10)}`, createdAt: at + i },
)
function Chat() {
  const [loading, setLoading] = useState(false)
  w.loading = setLoading
  const shell = useRef<HTMLElement>(null)
  useVisualViewportFit(shell)
  return (
    <TooltipProvider>
      <section ref={shell} data-chat-session-id="chat" className="conversation-surface flex h-dvh flex-col">
        <MessageList messages={messages} />
        <footer className="px-3 pb-3"><Composer sessionId="chat" model="made-up::model" modelOptions={[]} permissionMode="manual" thinkingLevel="default" onModelChange={() => {}} onThinkingLevelChange={() => {}} onPermissionModeChange={() => {}} onSubmit={({ text }: { text: string }) => { w.sent.push(text) }} onTextChange={() => {}} onAttachmentsChange={() => {}} submitBlocked={loading} holdSubmit={loading} /></footer>
      </section>
    </TooltipProvider>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(<Chat />)
