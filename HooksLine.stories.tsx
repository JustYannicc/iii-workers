import type { Meta, StoryObj } from '@storybook/react-vite'
import { setChatCapabilitiesForTests } from '@/lib/chat-capabilities'
import {
  type HarnessEntry,
  type HarnessHooks,
  setHarnessCatalogForTests,
} from '@/lib/harnesses'
import { HarnessesSection } from './HarnessesSection'

const row = (id: string, name: string, worker: string, description: string, hooks?: HarnessHooks) =>
  ({ id, name, worker, description, state: 'ready', capabilities: {}, hooks }) as HarnessEntry

function Rows() {
  setChatCapabilitiesForTests({ harnesses: true })
  setHarnessCatalogForTests({
    default: 'iii',
    harnesses: [
      row('iii', 'iii', 'harness', 'The harness built into this engine.', { refuse: 'every', add: true, hear: true }),
      row('claude-code', 'Claude Code', 'provider-claude-code', 'Anthropic’s coding agent, on your own plan.', { refuse: 'every', add: true, hear: true }),
      row('acp-codex', 'Codex', 'acp-client', 'OpenAI’s coding agent.', { refuse: 'asked', add: true, hear: true }),
      row('acp-old', 'An older worker', 'acp-client', 'It takes notes alone.', { add: true, hear: false }),
      row('acp-none', 'One that says nothing', 'acp-client', 'No hook reaches it.', { add: false, hear: false }),
    ],
  })
  return (
    <div className="mx-auto max-w-3xl p-4">
      <HarnessesSection />
    </div>
  )
}

export default { title: 'Settings/HooksLine', component: Rows } satisfies Meta<typeof Rows>
export const All: StoryObj<typeof Rows> = {}
