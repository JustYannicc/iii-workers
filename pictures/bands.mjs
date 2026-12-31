// bands.mjs BEFORE AFTER: per picture with the same name, the boxes that differ, split at gaps of 12 px in height
import { createRequire } from 'node:module'; import { readdirSync } from 'node:fs'; import { join } from 'node:path'
const store = process.env.STORE, sharp = createRequire(join(store, readdirSync(store).find((d) => d.startsWith('sharp@')), 'node_modules/sharp/package.json'))('sharp')
sharp.concurrency(1); const [b, a] = process.argv.slice(2), raw = (f) => sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true })
for (const f of readdirSync(b).sort()) { const [x, y] = await Promise.all([raw(join(b, f)), raw(join(a, f))]); const W = x.info.width, H = x.info.height
  if (W !== y.info.width || H !== y.info.height) { console.log(f, 'SIZE'); continue }
  const out = []; let c = null
  for (let q = 0; q < H; q++) { let l = 1e9, r = -1; for (let p = 0; p < W; p++) { const i = (q * W + p) * 3; if (Math.abs(x.data[i] - y.data[i]) > 8 || Math.abs(x.data[i + 1] - y.data[i + 1]) > 8 || Math.abs(x.data[i + 2] - y.data[i + 2]) > 8) { if (p < l) l = p; r = p } }
    if (r >= 0) { if (c && q - c[3] < 12) { c[0] = Math.min(c[0], l); c[2] = Math.max(c[2], r); c[3] = q } else out.push((c = [l, q, r, q])) } }
  if (out.length) console.log(f, out.map((o) => o.join(',')).join(' | ')) }
