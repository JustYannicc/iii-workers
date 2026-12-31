// diffs.mjs DIR...: for each before/after pair: changed pixels, strongest change, box (STORE = a node_modules/.pnpm with sharp in it)
import { createRequire } from 'node:module'; import { readdirSync } from 'node:fs'; import { join } from 'node:path'
const store = process.env.STORE
const sharp = createRequire(join(store, readdirSync(store).find((d) => d.startsWith('sharp@')), 'node_modules/sharp/package.json'))('sharp')
sharp.concurrency(1)
const files = process.argv.slice(2).flatMap((d) => readdirSync(d, { recursive: true }).filter((f) => f.endsWith('-1before.png')).map((f) => join(d, f)))
const raw = (f) => sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true })
const out = []
await Promise.all(Array.from({ length: 4 }, async () => { for (let b; (b = files.pop()); ) {
  const [x, y] = await Promise.all([raw(b), raw(b.replace('-1before.png', '-2after.png'))]); const name = b.split('/').pop().slice(0, -12)
  if (x.info.width !== y.info.width || x.info.height !== y.info.height) { out.push(`${name} SIZE ${x.info.width}x${x.info.height} ${y.info.width}x${y.info.height}`); continue }
  let n = 0, max = 0, l = 1e9, t = 1e9, r = 0, w = 0; const W = x.info.width
  for (let i = 0; i < x.data.length; i += 3) { const d = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])); if (d > max) max = d; if (d > 8) { n++; const p = i / 3, c = p % W, q = (p - c) / W; if (c < l) l = c; if (c > r) r = c; if (q < t) t = q; if (q > w) w = q } }
  out.push(`${name} ${n} max ${max}` + (n ? ` box ${l},${t}-${r},${w} of ${W}x${x.info.height}` : ''))
} }))
console.log(out.sort().join('\n'))
