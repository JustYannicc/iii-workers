export * from '../src/lib/iii-client'
const never = { call: async () => { throw new Error('no engine') }, on: () => () => {}, observe: () => () => {}, browserId: 'b' }
export const getIiiClient = async () => never as never
