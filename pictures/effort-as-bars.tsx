import { ModelPicker } from '../src/components/chat/ModelPicker'
import { writeAppearance } from '../src/lib/appearance-prefs'
import { AppearanceRows } from '../src/pages/Configuration/tabs/AppearanceRows'
import type { ModelOption } from '../src/types/chat'
import { offer, Rows } from './base'

const model = (efforts: string[]): ModelOption => ({ id: 'openai::luna', label: 'Luna', supportsThinking: true, supportsThinkingOff: true, reasoningEfforts: efforts.map((effort) => ({ effort })) })
const provider = { id: 'openai', display_name: 'OpenAI', supports_model_listing: true, credential_env_var: 'KEY', configured: true, available: true }
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const buttons = () => (
  <div className="flex flex-wrap items-center gap-6 bg-background p-6">
    {['default', 'off', ...LEVELS].map((level) => (
      <div key={level} className="flex flex-col items-start gap-2 text-xs text-muted-foreground">
        {level}
        <div className="composer-shell"><ModelPicker value="openai::luna" options={[model(LEVELS)]} providers={[provider]} thinkingLevel={level as never} onChange={() => {}} onThinkingLevelChange={() => {}} showRefresh={false} /></div>
      </div>
    ))}
  </div>
)
offer({
  word: () => (writeAppearance({ effortDisplay: 'label' } as never), buttons()),
  bars: () => (writeAppearance({ effortDisplay: 'bars' } as never), buttons()),
  settings: () => <Rows><AppearanceRows /></Rows>,
})
