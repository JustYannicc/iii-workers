// new-findings.mjs BASE FILE...: Biome over these files here and as they are in BASE; red only for errors that are new.
import { execFileSync, spawnSync } from 'node:child_process'
const [base, ...all] = process.argv.slice(2)
// Not the package file: with BASE's in place pnpm finds that the lock file doesn't fit, and stops.
const files = all.filter((f) => !/(^|\/)package\.json$/.test(f))
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' })
const errors = (list) => {
  const count = new Map()
  if (!list.length) return count
  const run = spawnSync('pnpm', ['exec', 'biome', 'check', '--reporter=json', '--max-diagnostics=5000', ...list], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const start = run.stdout.indexOf('{'); if (start < 0) throw new Error(`Biome said nothing: ${run.stdout}${run.stderr}`) // not exit: the files go back first
  for (const d of JSON.parse(run.stdout.slice(start)).diagnostics) {
    if (d.severity !== 'error' && d.severity !== 'fatal') continue
    const at = d.location?.path, key = `${typeof at === 'string' ? at : at?.file} ${d.category}`
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  return count
}
const now = errors(files)
const old = files.filter((f) => spawnSync('git', ['cat-file', '-e', `${base}:./${f}`]).status === 0)
let before
try { if (old.length) git('checkout', '-q', base, '--', ...old); before = errors(old) } finally { git('checkout', '-q', 'HEAD', '--', ...files) }
const fresh = [...now].filter(([key, n]) => n > (before.get(key) ?? 0))
console.log(`${files.length} files, ${[...now.values()].reduce((a, b) => a + b, 0)} errors here, ${[...before.values()].reduce((a, b) => a + b, 0)} in ${base.slice(0, 10)}, new: ${fresh.length}`)
for (const [key, n] of fresh) console.log(`NEW ${key} (${before.get(key) ?? 0} → ${n})`)
process.exit(fresh.length ? 1 : 0)
