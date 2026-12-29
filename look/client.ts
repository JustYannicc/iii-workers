// No engine: every question gets nothing.
export * from '../src/lib/iii-client'
const off = () => () => {}
const client = new Proxy({}, { get: (_, key) => (key === 'then' ? undefined : key === 'call' ? async () => null : off) })
export const getIiiClient = async () => client as never
