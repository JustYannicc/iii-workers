import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatView } from '@/components/chat/ChatView'
import { TooltipProvider } from '@/components/shadcn/tooltip'
import { seedChatProjectsForTests } from '@/hooks/use-chat-projects'
import { setChatCapabilitiesForTests } from '@/lib/chat-capabilities'
import { chatMentionViews, publishLiveMentionViews } from '@/lib/mentions/live-views'
import { setMentionSessionOpener } from '@/lib/mentions/open-session'
import { registerExtPage } from '@/lib/ui-slots'
import { Ctx } from './ctx'
import '../src/index.css'

const q = new URLSearchParams(location.search)
const log: string[] = []
;(window as any).__log = log
const base = { model: 'anthropic::claude', hydrated: true, started: true, createdAt: 1, updatedAt: Date.now(),
  messages: [{ id: 'u', role: 'user', content: 'Why does the login fail?', createdAt: 1 }, { id: 'a', role: 'assistant', content: 'The session cookie is dropped on the redirect.', createdAt: 2 }] }
const LONG = 'Investigate why the nightly release smoke test keeps timing out on every second run'
const all: any[] = [
  { ...base, id: 'parent', title: 'Plan the release', projectId: 'p1', workingDir: '/home/y/w/workers' },
  { ...base, id: 'longparent', title: LONG, projectId: 'p1' },
  { ...base, id: 'plain', title: 'Fix login bug', projectId: 'p1', workingDir: '/home/y/w/workers' },
  { ...base, id: 'noproject', title: 'Fix login bug' },
  { ...base, id: 'subagent', title: 'Read the failing tests', projectId: 'p1', parentId: 'parent', workingDir: '/home/y/w/workers' },
  { ...base, id: 'fork', title: 'Try it without cookies', projectId: 'p1', forkedFrom: 'parent' },
  { ...base, id: 'forknoproject', title: 'Try it without cookies', forkedFrom: 'parent' },
  { ...base, id: 'longfold', title: 'Collect the timings of the last thirty runs', projectId: 'p1', parentId: 'longparent', workingDir: '/home/y/w/workers' },
  { ...base, id: 'everything', title: LONG, projectId: 'p2', parentId: 'longparent', harness: 'claude-code', agentProfile: { id: 'reviewer', name: 'Reviewer of long things' } },
  { ...base, id: 'schedule', title: 'What broke overnight', projectId: 'p1', sessionMetadata: { started_by: { kind: 'schedule', worker: 'cron', name: 'Morning check', id: 'a1' } } },
  { ...base, id: 'longschedule', title: LONG, projectId: 'p1', sessionMetadata: { started_by: { kind: 'schedule', worker: 'cron', name: 'Every weekday morning check of the nightly' } } },
  { ...base, id: 'readonly', title: 'Fix login bug', projectId: 'p1', sessionMetadata: { read_only: true } },
  { ...base, id: 'claude', title: 'Fix login bug', projectId: 'p1', harness: 'claude-code', workingDir: '/home/y/w/workers' },
  { ...base, id: 'draft', title: '', projectId: 'p1', draft: true, messages: [], started: false },
]
setChatCapabilitiesForTests({ projects: true, harnesses: true, setDescription: true })
seedChatProjectsForTests([
  { id: 'p1', name: 'iii-hq-workers', color: 'blue', folders: ['/home/y/w/workers'] },
  { id: 'p2', name: 'customer-portal-frontend-and-everything-behind-it', color: 'green', folders: ['/home/y/w/portal'] },
] as any, 100)
registerExtPage({ id: 'cron', title: 'Schedules', scope: 'cron', path: 'x', render: () => null } as any)
setMentionSessionOpener((id) => log.push(`open ${id}`))

function App() {
  const [chats, setChats] = useState(all)
  publishLiveMentionViews('session', chatMentionViews(chats))
  const conversation = chats.find((c) => c.id === (q.get('chat') ?? 'plain'))
  const noop = () => {}
  const ctx = {
    backend: { id: 'real' }, conversations: chats, connectionState: 'connected',
    harnessStatus: { present: true, loading: false, installing: false, error: null },
    getDraftText: () => undefined, getDraftAttachments: () => undefined, setDraftText: noop, setDraftAttachments: noop,
    setHarness: noop, newChatModel: () => null, saveDetails: noop, setSystemPrompt: noop, setAgentProfile: noop,
    moveToProject: (id: string, projectId: string) => setChats((l) => l.map((c) => (c.id === id ? { ...c, projectId } : c))),
    rename: (id: string, title: string) => { log.push(`rename ${title}`); setChats((l) => l.map((c) => (c.id === id ? { ...c, title } : c))) },
    modelOptions: [{ id: 'anthropic::claude', label: 'Claude' }], presentProviders: [], refreshModels: noop, refreshingModels: false,
  }
  return (
    <Ctx.Provider value={ctx}>
      <div className="chat-surface flex h-dvh min-h-0 flex-col font-inter">
        <ChatView conversation={conversation} backend={{ id: 'real', stream: async function* () {} } as any}
          modelOptions={[{ id: 'anthropic::claude', label: 'Claude' }] as any} panelTitle={conversation.title || 'New chat'}
          onRequestClose={noop} onBack={innerWidth < 640 ? noop : undefined}
          onCreateInProject={(f) => log.push(`new in ${f}`)} onRemove={(id) => log.push(`remove ${id}`)}
          onUpdateModel={noop} onUpdateThinkingLevel={noop} onUpdateWorkingDir={noop} onAppendMessage={noop} onPatchMessage={noop} onCompactConversation={noop} />
      </div>
    </Ctx.Provider>
  )
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}><TooltipProvider delay={150}><App /></TooltipProvider></QueryClientProvider>)
