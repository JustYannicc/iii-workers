// @ts-nocheck: a page for pictures only, never part of a pull request.
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MessageList } from './components/chat/MessageList'
import { TooltipProvider } from './components/shadcn/tooltip'
import { FileNavigationContext } from './lib/file-navigation'
import './index.css'
import './components/chat/conversation-design.css'
window.__opened = []
const open = async (ref) => {
  window.__opened.push(ref.path)
  if (ref.path.includes('gone')) throw new Error('This file is not in the folder of this chat.')
}
function App() {
  const [chat, setChat] = useState({ id: 'a', messages: [] })
  useEffect(() => { window.__show = (id, messages, props) => setChat({ id, messages, props }) }, [])
  return (
    <TooltipProvider>
      <FileNavigationContext value={open}>
        <div data-chat-session-id={chat.id} className="conversation-surface @container flex h-screen min-h-0 flex-col bg-bg">
          <MessageList key={chat.id} sessionId={chat.id} messages={chat.messages} {...chat.props} />
        </div>
      </FileNavigationContext>
    </TooltipProvider>
  )
}
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') ?? 'light'
createRoot(document.getElementById('root')).render(<App />)
