// Which files the start page pulls in by itself, and what is in them.
import { build } from 'vite'
import { writeFileSync } from 'node:fs'
let chunks
const dump = { name: 'dump', enforce: 'post', generateBundle(_, bundle) { chunks = Object.values(bundle).filter((c) => c.type === 'chunk').map((c) => ({ file: c.fileName, entry: c.isEntry, dynamic: c.isDynamicEntry, size: Buffer.byteLength(c.code), imports: c.imports, later: c.dynamicImports, css: [...(c.viteMetadata?.importedCss ?? [])], modules: Object.entries(c.modules).map(([id, m]) => [id.replace(/^.*\/(ade\/web\/src|packages|node_modules\/\.pnpm)\//, '$1/').replace('ade/web/src/', ''), m.renderedLength]).sort((a, b) => b[1] - a[1]) })) } }
await build({ plugins: [dump], logLevel: 'warn', build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'app', tags: ['$initial'] }] } } } } })
const by = new Map(chunks.map((c) => [c.file, c])), first = new Set()
const take = (f) => { const c = by.get(f); if (!c || first.has(f)) return; first.add(f); c.imports.forEach(take) }
chunks.filter((c) => c.entry).forEach((c) => take(c.file))
const now = [...first].map((f) => by.get(f)).sort((a, b) => b.size - a.size)
console.log('CUT start files', now.length, 'kB', Math.round(now.reduce((s, c) => s + c.size, 0) / 1000), 'of', chunks.length)
for (const c of now) console.log('CUT', (c.size / 1000).toFixed(1), c.file, c.modules.length, c.size < 60000 ? c.modules.slice(0, 6).map(([m, n]) => `${m.split('/').pop()}:${n}`).join(' ') : '')
for (const c of chunks) for (const [m, n] of c.modules) if (/chat\/find\/|[mM]inimap|find-text/.test(m)) console.log('MOD', m.replace('components/chat/', ''), n, first.has(c.file) ? 'START' : 'later', c.file)
for (const c of chunks) if (c.dynamic && c.modules.some(([m]) => /chat\/find\/|[mM]inimap/.test(m))) console.log('LATER', c.file, (c.size / 1000).toFixed(1), 'pulls', c.imports.filter((f) => !first.has(f)).join(' '))
import { readdirSync, statSync, readFileSync } from 'node:fs'
const css = readdirSync('dist/assets').filter((f) => f.endsWith('.css')).map((f) => [f, statSync('dist/assets/' + f).size]).sort((a, b) => b[1] - a[1])
console.log('CSS', css.slice(0, 5).map(([f, n]) => `${f} ${Math.round(n / 1000)}`).join(', ')); console.log('HTML', readFileSync('dist/index.html', 'utf8').match(/<(script|link)[^>]*assets[^>]*>/g).join('\nHTML '))
