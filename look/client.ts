// No engine: a page says what it answers, every other question gets nothing.
export * from '../src/lib/iii-client'
export const answers: Record<string, (payload: any) => unknown> = {}
export const calls: [string, unknown][] = []
const off = () => () => {}
const call = async (id: string, payload: unknown) => {
  calls.push([id, payload])
  if (id === 'engine::functions::list') return { functions: Object.keys(answers).map((function_id) => ({ function_id })) }
  return (await answers[id]?.(payload)) ?? null
}
const client = new Proxy({}, { get: (_, key) => (key === 'then' ? undefined : key === 'call' ? call : key === 'browserId' ? 'look' : off) })
export const getIiiClient = async () => client as never
