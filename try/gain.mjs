// gain.mjs BUNDLE.mjs in.f32 out.f32: a page's own gain over 16 kHz samples, 100 ms at a time.
import { readFileSync, writeFileSync } from 'node:fs'
const [bundle, from, to] = process.argv.slice(2)
const { applyAutoGain } = await import(bundle)
const bytes = readFileSync(from)
const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
const state = { gain: 1 }
const out = new Float32Array(all.length)
for (let at = 0; at < all.length; at += 1600) out.set(applyAutoGain(all.slice(at, at + 1600), state), at)
writeFileSync(to, Buffer.from(out.buffer))
