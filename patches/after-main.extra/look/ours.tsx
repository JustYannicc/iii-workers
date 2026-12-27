import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RichComposerFromProps } from '../src/components/chat/composer/tiptap/like-classic/props.fixture'
import { MessageList } from '../src/components/chat/MessageList'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import type { Message } from '../src/types/chat'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'
const w = window as unknown as { sent: string[]; loading: (on: boolean) => void }
w.sent = []
const at = new Date(2026, 11, 27, 9, 41).getTime()
const messages: Message[] = Array.from({ length: 12 }, (_, i) =>
  i % 2 === 0
    ? { id: `u${i}`, role: 'user', content: i === 10 ? 'Which train gets me to the workshop before nine?' : `Question ${i}`, createdAt: at + i }
    : { id: `a${i}`, role: 'assistant', content: i === 11 ? 'Take the **07:12**. It arrives at 08:34, ten minutes on foot from the workshop.\n\n- The 07:42 arrives at 09:04, too late.\n- The 06:42 works too, with a change on the way.' : `Answer ${i}. ${'Some words to read back. '.repeat(10)}`, createdAt: at + i },
)
function Chat() {
  const [loading, setLoading] = useState(false)
  w.loading = setLoading
  return (
    <TooltipProvider>
      <div className="flex h-dvh flex-col">
        <MessageList messages={messages} />
        <RichComposerFromProps model="made-up::model" modelOptions={[]} permissionMode="manual" thinkingLevel="default" onModelChange={() => {}} onThinkingLevelChange={() => {}} onPermissionModeChange={() => {}} onSubmit={({ text }: { text: string }) => { w.sent.push(text) }} onTextChange={() => {}} onAttachmentsChange={() => {}} submitBlocked={loading} holdSubmit={loading} />
      </div>
    </TooltipProvider>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(<Chat />)
