// weigh.mjs DIST: what the built console's first load weighs: the page's own scripts, all they import at once, and its styles
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
const dist = resolve(process.argv[2]), html = readFileSync(join(dist, 'index.html'), 'utf8'), seen = new Map()
const add = (f) => { if (seen.has(f) || !existsSync(f)) return; const b = readFileSync(f); seen.set(f, [b.length, gzipSync(b).length]); if (f.endsWith('.js')) for (const m of b.toString().matchAll(/(?:from|import)\s*["'](\.{1,2}\/[^"']+\.js)["']/g)) add(resolve(dirname(f), m[1])) }
for (const m of html.matchAll(/(?:src|href)="\/?([^"]+\.(?:js|css))"/g)) add(join(dist, m[1].replace(/^\.\//, '')))
const all = (d) => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? all(join(d, x.name)) : [join(d, x.name)]))
const js = all(dist).filter((f) => /\.(js|css)$/.test(f)).map((f) => readFileSync(f)), kb = (n) => (n / 1024).toFixed(1) + ' KB'
const sum = [...seen.values()].reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0])
console.log('FIRST LOAD', seen.size, 'files', kb(sum[0]), kb(sum[1]), 'gzip'); console.log('ALL SCRIPTS AND STYLES', js.length, 'files', kb(js.reduce((a, b) => a + b.length, 0)), kb(js.reduce((a, b) => a + gzipSync(b).length, 0)), 'gzip')
