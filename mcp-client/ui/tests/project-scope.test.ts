import type { ExtensionIii } from '@iii-dev/console-ui'
import { describe, expect, it, vi } from 'vitest'
import { panelProject, projectChoice } from '../src/project-scope'

const projects = [{ id: 'p1', name: 'Books' }, { id: 'p2', name: 'Paper' }]
const list = (tool_switches?: string[]) => ({
  call: vi.fn().mockResolvedValue({ projects, tool_switches }),
}) as unknown as ExtensionIii

describe('Use it in', () => {
  it('offers every project by default and selects a project link by id', async () => {
    const iii = list(['skills', 'servers'])
    const choice = await projectChoice(iii, '')
    expect(iii.call).toHaveBeenCalledWith('harness::projects::list', { version: 2 }, expect.anything())
    expect(choice).toEqual({
      value: '',
      options: [
        { value: '', label: 'Every project' },
        { value: 'p1', label: 'Only Books' },
        { value: 'p2', label: 'Only Paper' },
      ],
    })
    const id = panelProject({ addForProject: 'p2' })
    expect(id).toBe('p2')
    expect(await projectChoice(iii, id!)).toEqual({ ...choice, value: 'p2' })
  })

  it('shows no choice on a harness without server switches', async () => {
    expect(await projectChoice(list(), '')).toBeNull()
    expect(await projectChoice(list(['skills']), '')).toBeNull()
  })

  it('never defaults a missing project to every project', async () => {
    await expect(projectChoice(list(['servers']), 'gone')).rejects.toThrow()
    await expect(projectChoice(list(), 'p1')).rejects.toThrow()
  })

  it('does not treat an edit or invalid context as a new server', () => {
    for (const context of [null, 'p1', { server: 'files' }, { addForProject: 1 }, { addForProject: ' ' },
      { server: 'files', addForProject: 'p1' }])
      expect(panelProject(context)).toBeNull()
  })
})
