// @ts-nocheck: a page for measuring only, never part of a pull request.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatView } from './components/chat/ChatView'
import { TooltipProvider } from './components/shadcn/tooltip'
import './index.css'
const q = new URLSearchParams(location.search)
const PROSE = 'The transcript has to keep its reader in place while rows come and go. '
const call = (id) => ({ id, role: 'function-call', functionId: 'shell::run', description: `call ${id}`, input: { command: id }, output: { ok: true }, functionCallId: `fc_${id}`, createdAt: 0 })
const turn = (i) => [
  { id: `u${i}`, role: 'user', content: `Question ${i}`, createdAt: i * 1000 },
  { id: `i${i}`, role: 'assistant', content: `Intro ${i}. ${PROSE.repeat(1 + ((i * 3) % 8))}`, stopReason: 'function_call', createdAt: i * 1000 },
  ...Array.from({ length: ((i * 7) % 5) + 2 }, (_, p) => call(`c${i}-${p}`)),
  { id: `r${i}`, role: 'assistant', content: `Reply ${i}. ${PROSE.repeat(2 + ((i * 5) % 20))}\n\n- one\n- two\n\n\`\`\`ts\nconst a = ${i}\n\`\`\``, stopReason: 'end', createdAt: i * 1000 },
]
const MODELS = [{ id: 'openai::gpt-5', label: 'gpt-5', contextWindow: 400_000 }]
const backend = { id: 'still', async *stream() {} }
const none = () => {}
function App() {
  const [convo, setConvo] = useState(() => ({ id: 'long', title: 'long', model: MODELS[0].id, hydrated: true, messages: Array.from({ length: Number(q.get('turns')) || 10 }, (_, i) => turn(i)).flat(), createdAt: 1, updatedAt: 1 }))
  const patch = useCallback((_id, mid, p) => setConvo((c) => ({ ...c, messages: c.messages.map((m) => (m.id === mid ? { ...m, ...p } : m)) })), [])
  useEffect(() => {
    let text = 'It starts. '
    window.__start = () => setConvo((c) => ({ ...c, status: 'working', messages: [...c.messages, { id: 'live-q', role: 'user', content: 'Go on', createdAt: Date.now() }, { id: 'live', role: 'assistant', content: text, streaming: true, createdAt: Date.now() }] }))
    window.__word = (w) => { text += w; setConvo((c) => ({ ...c, updatedAt: Date.now(), messages: [...c.messages.slice(0, -1), { ...c.messages[c.messages.length - 1], content: text }] })) }
  }, [])
  return <div className="flex h-screen min-h-0 flex-col overflow-hidden"><ChatView conversation={convo} backend={backend} modelOptions={MODELS} onUpdateModel={none} onUpdateThinkingLevel={none} onUpdateWorkingDir={none} onAppendMessage={none} onPatchMessage={patch} onCompactConversation={none} /></div>
}
document.documentElement.dataset.theme = q.get('theme') ?? 'light'
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><App /></TooltipProvider></QueryClientProvider>)
