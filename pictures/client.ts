const dirs = (path: string) => ['api', 'assets', 'docs', 'packages', 'web'].map((name) => ({ name, path: `${path}/${name}`, kind: 'dir' }))
export const getIiiClient = async () => ({
  call: async (id: string, input: { path?: string; memory_id?: string; id?: string } = {}) => {
    if (id.startsWith('memory::')) { const m = { id: input.memory_id ?? input.id ?? 'm1', text: 'The person prefers short answers and tests that name what they prevent.', content: 'The person prefers short answers and tests that name what they prevent.', kind: 'preference', type: 'preference', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', tags: [], pinned: false, entities: [] }; return { memory: m, ...m } }
    if (input.path) return { entries: dirs(input.path), ok: true }
    return { roots: ['/workspace/shop'], root: '/workspace/shop' }
  },
})
