// Makes the engine as large as a real one: node large.mjs ENGINE_URL FUNCTIONS CALLS WORKERS. Stays until killed.
import { registerWorker } from 'iii-sdk'
const [url, functions, calls, workers] = process.argv.slice(2).map((v, i) => (i ? Number(v) : v))
const all = Array.from({ length: workers }, (_, w) => registerWorker(url, { workerName: `garden-${w}` }))
const words = 'reads the orders of a garden shop and says which trees are still missing from the delivery that left the nursery this week '
const format = (i) => ({ type: 'object', required: ['id'], properties: Object.fromEntries(Array.from({ length: 6 }, (_, k) => [`field_${k}`, { type: 'string', description: words.slice(0, 60) + i }])) })
for (let i = 0; i < functions; i++) all[i % workers].registerFunction(`garden-${i % 60}::trees::action-${i}`, async () => ({ ok: true }), { description: `Number ${i}: ${words}${words}`, request_format: format(i), response_format: format(i) })
await new Promise((r) => setTimeout(r, 5_000))
let done = 0
await Promise.all(Array.from({ length: 48 }, async () => { while (done < calls) { const i = done++ % 60; await all[0].call({ function_id: `garden-${i}::trees::action-${i}`, payload: { id: String(done) }, timeoutMs: 20_000 }).catch(() => {}) } }))
console.log(`large: ${functions} functions from ${workers} workers, ${done} calls made`)
setInterval(() => {}, 1e6)
