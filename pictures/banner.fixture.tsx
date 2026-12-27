import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { TooltipProvider } from '../src/components/shadcn/tooltip'
import { AccountsStatus } from '../src/components/chat/AccountCards'
import { ConversationLoadNotice } from '../src/components/chat/ConversationLoadNotice'
import { SystemNotice } from '../src/components/chat/SystemNotice'
import { StatusPanel } from '../src/components/ui/StatusPanel'
import { UsageFooter } from '../src/components/chat/UsageFooter'
import { SetupNotice } from '../src/components/onboarding/SetupNotice'
import { seedClaudeAccountsForTests } from '../src/lib/backend/claude-accounts'
import { setChatCapabilitiesForTests } from '../src/lib/chat-capabilities'
import { usageFixture } from '../src/stories/fixtures/claude-accounts-fixtures'
import '../src/components/chat/conversation-design.css'
import '../src/index.css'

const NOW = Date.now()
const none = () => {}
setChatCapabilitiesForTests({ harnessRetry: true, tmuxAccounts: true, tmuxCredential: true } as never)
seedClaudeAccountsForTests({
  usage: usageFixture(NOW, {
    suggestion: { id: 'sug_1', from: 'default', to: 'side-project', reason: 'week_90', following: 2, at_ms: NOW },
  } as never),
} as never)

const setup = (phase: string, more = {}) => (
  <SetupNotice
    {...({
      phase,
      setup: { serving: [], connect: [], signedOut: [], judgeAnswering: null, judge: null },
      snapshot: { tools: [], toolsError: null, providers: [], providersError: null, detections: [], envFile: '.env', installed: new Set() },
      activity: [
        { id: 1, group: 'models', title: 'Added the model router', status: 'done', startedAt: NOW - 9000 },
        { id: 2, group: 'models', title: 'Connecting Claude Code', status: 'running', note: 'Downloading', noteAt: NOW - 3000, startedAt: NOW - 4000 },
      ],
      tour: { kind: 'idle' },
      onTour: none, onAddProvider: none, onOpenSetup: none, onDismiss: none, onSkipStep: none,
      ...more,
    } as never)}
  />
)
const status = (tone: string, text: string) =>
  <AccountsStatus {...({ data: { claude: null, nameOf: (id: string) => id }, actions: { status: { tone, text } } } as never)} />
const notice = (tone: string, content: string, more = {}) =>
  <SystemNotice message={{ id: tone, role: 'system', kind: 'notice', tone, content, createdAt: NOW, ...more } as never} />

const parts: Record<string, () => ReactNode> = {
  'setup-running': () => setup('running'),
  'setup-done': () => setup('done'),
  'setup-failed': () => setup('failed'),
  'account-info-narrow': () => <div className="w-60">{status('info', 'New chats use Work from now on.')}</div>,
  'account-alert-narrow': () => <div className="w-60">{status('alert', 'Could not switch to Personal: the sign-in has expired.')}</div>,
  'long-path-narrow': () => <div className="w-60"><StatusPanel variant="warn" headline={`Not a folder: /workspace/${'long-project-name'.repeat(8)}`} detail={'/another/' + 'x'.repeat(120)} /></div>,
  suggestion: () => <div className="flex h-96 w-64 flex-col justify-end bg-sidebar"><UsageFooter /></div>,
  'notice-info': () => notice('info', 'Turn stopped'),
  'notice-warn': () => notice('warn', 'The model answered slowly. The next message uses the same model.'),
  'notice-error': () => notice('error', 'The turn failed. The provider refused the request.', { nextActions: ['Try again', 'Choose another model'], technicalDetails: { code: 'E_PROVIDER', status: 500 } }),
  loading: () => <div className="relative h-24 w-full"><ConversationLoadNotice loading onRetry={none} /></div>,
  'loading-failed': () => <div className="relative h-24 w-full"><ConversationLoadNotice loading={false} error="Could not load conversations." onRetry={none} /></div>,
}
createRoot(document.getElementById('root') as HTMLElement).render(
  <TooltipProvider>
    <div className="flex flex-col gap-6 p-4">
      {Object.entries(parts).map(([name, draw]) => (
        <div key={name}><div className="mb-1 text-xs text-ink-faint">{name}</div><div data-part={name} className="max-w-md">{draw()}</div></div>
      ))}
    </div>
  </TooltipProvider>,
)
