import { chatMentionViews, publishLiveMentionViews } from '@/lib/mentions/live-views'
import type { Message } from '@/types/chat'
import { MessageList } from './MessageList'

const chats = [
  ['s_login', 'Fix login bug'],
  ['s_iii', 'iii'],
  ['s_long', 'Investigate why the nightly release smoke test keeps timing out on the slowest machine'],
  ['s_rtl', 'إصلاح خطأ تسجيل الدخول'],
]
const messages: Message[] = [
  { id: 'mine', role: 'user', content: 'Watch the login work', createdAt: 1 },
  ...chats.map(([sessionId, title], i) => ({
    id: `m${i}`,
    role: 'user' as const,
    content: 'Tests are green\n\nThe branch is ready for you.',
    sender: { kind: 'session' as const, sessionId, title },
    createdAt: 2 + i,
  })),
  { id: 'unknown', role: 'user', content: 'Done, have a look', sender: { kind: 'session', sessionId: 's_unread' }, createdAt: 9 },
]
export default { title: 'Proof/Sent by a chat' }
export const Rows = {
  render: () => {
    publishLiveMentionViews('session', chatMentionViews(chats.map(([id, title]) => ({ id, title }))))
    return (
      <div style={{ height: 520 }} className="flex flex-col">
        <MessageList messages={messages} sessionId="here" />
      </div>
    )
  },
}
