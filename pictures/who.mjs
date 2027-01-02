// who.mjs DIST: which packages the built console's first load is made of (needs source maps)
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
const store = resolve('node_modules/.pnpm'), codec = readdirSync(store).find((d) => d.startsWith('@jridgewell+sourcemap-codec@'))
const { decode } = createRequire(join(store, codec, 'node_modules/@jridgewell/sourcemap-codec/package.json'))('@jridgewell/sourcemap-codec')
const dist = resolve(process.argv[2]), html = readFileSync(join(dist, 'index.html'), 'utf8'), seen = new Set(), bytes = new Map()
const name = (s) => { const m = [...s.matchAll(/node_modules\/(?!\.pnpm\/)((?:@[^/]+\/)?[^/]+)/g)].pop(); return m ? m[1] : 'OURS ' + (s.match(/(?:ade\/web\/src|src|packages)\/[^/]+(?:\/[^/]+)?/)?.[0] ?? s.slice(-40)) }
function add(f) {
  if (seen.has(f) || !existsSync(f)) return; seen.add(f); const code = readFileSync(f, 'utf8')
  for (const m of code.matchAll(/(?:from|import)\s*["'](\.{1,2}\/[^"']+\.js)["']/g)) add(resolve(dirname(f), m[1]))
  if (!existsSync(f + '.map')) return
  const map = JSON.parse(readFileSync(f + '.map', 'utf8')), lines = code.split('\n')
  decode(map.mappings).forEach((segs, l) => segs.forEach((s, i) => { if (s.length < 4) return; const n = (segs[i + 1]?.[0] ?? lines[l].length) - s[0], k = name(map.sources[s[1]] ?? '?'); bytes.set(k, (bytes.get(k) ?? 0) + n) }))
}
for (const m of html.matchAll(/(?:src|href)="\/?([^"]+\.js)"/g)) add(join(dist, m[1].replace(/^\.\//, '')))
for (const [k, n] of [...bytes].sort((a, b) => b[1] - a[1]).filter(([, n]) => n > 3000)) console.log('WHO', (n / 1024).toFixed(1).padStart(8), 'KB', k)
