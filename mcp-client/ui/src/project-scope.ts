import type { ExtensionIii } from '@iii-dev/console-ui'
import { errorCode, errorMessage } from '@iii-dev/console-ui/format'
import { type SaveBefore, type SaveDeps, saveEntry } from './save'

type Project = { id: string; name: string }
type Projects = { tool_switches?: string[]; projects?: Project[] }

export function panelProject(context: unknown): string | null {
  if (!context || typeof context !== 'object' || 'server' in context || !('addForProject' in context)) return null
  const id = context.addForProject
  return typeof id === 'string' && id.trim() ? id : null
}

export interface ProjectChoice {
  options: { value: string; label: string }[]
  value: string
}

/** Only a listed project can be preselected. Never silently widen a project link to every project. */
export async function projectChoice(iii: ExtensionIii, requested: string): Promise<ProjectChoice | null> {
  const list = await iii.call<Projects>('harness::projects::list', { version: 2 }, { timeoutMs: 10000 })
  const projects =
    Array.isArray(list?.tool_switches) && list.tool_switches.includes('servers') && Array.isArray(list.projects)
      ? list.projects.filter((p) => typeof p?.id === 'string' && p.id && typeof p.name === 'string' && p.name)
      : []
  if (requested && !projects.some((p) => p.id === requested)) throw new Error('This project is unavailable.')
  if (!projects.length) return null
  return {
    options: [
      { value: '', label: 'Every project' },
      ...projects.map(({ id, name }) => ({ value: id, label: `Only ${name}` })),
    ],
    value: requested,
  }
}

type Switches = { tools?: { servers?: Record<string, boolean> } }
type SwitchWrite = { name: string; projectId: string; step: 'project' | 'general' }
export type Unfinished = SwitchWrite & { message: string }

/** Keep the failed step, so a retry never rewrites the entry or a successful project change. */
export async function finishSwitches(iii: ExtensionIii, write: SwitchWrite): Promise<Unfinished | null> {
  const { name, projectId } = write
  let { step } = write
  try {
    if (step === 'project') {
      const answer = await iii.call<{ project: Switches & { id: string } }>('harness::projects::update', {
        id: projectId,
        tools: { servers: { [name]: true } },
      })
      if (answer?.project?.id !== projectId || answer.project.tools?.servers?.[name] !== true)
        throw new Error('The project did not confirm the change.')
      step = 'general'
    }
    const answer = await iii.call<{ settings: Switches }>('harness::chat-settings::set', {
      patch: { tools: { servers: { [name]: false } } },
    })
    if (answer?.settings?.tools?.servers?.[name] !== false) throw new Error('The settings did not confirm the change.')
    return null
  } catch (err) {
    const message =
      step === 'general' && errorCode(err)?.toLowerCase() === 'timeout'
        ? `We couldn't tell if “${name}” is off everywhere else.`
        : `Still on everywhere: “${name}”. ${errorMessage(err)}`
    return { name, projectId, step, message }
  }
}

/** Scope belongs to the add form alone. Approval and the configuration write must both finish first. */
export async function saveConnection(
  deps: SaveDeps,
  name: string,
  entry: Record<string, unknown>,
  before: SaveBefore | null,
  projectId: string,
) {
  const result = await saveEntry(deps, name, entry, before)
  const unfinished =
    result.saved && projectId
      ? await finishSwitches(deps.api.iii, { name, projectId, step: 'project' })
      : null
  return { ...result, unfinished }
}
