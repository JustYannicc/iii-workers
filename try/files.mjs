// Reads session files on its own, without the worker's code, and compares them entry by entry.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const names = (dir) => fs.readdirSync(dir).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort()

export function hash(file) {
  const sum = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  const buffer = Buffer.allocUnsafe(8 << 20)
  for (let read; (read = fs.readSync(fd, buffer)) > 0; ) sum.update(buffer.subarray(0, read))
  fs.closeSync(fd)
  return sum.digest('hex')
}

export function snapshot(dir) {
  const files = new Map()
  for (const name of names(dir)) {
    const file = path.join(dir, name)
    files.set(name, { hash: hash(file), size: fs.statSync(file).size, mode: fs.statSync(file).mode & 0o777 })
  }
  return files
}

export const total = (files) => [...files.values()].reduce((sum, file) => sum + file.size, 0)

const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
  return value
}
export const canonical = (value) => JSON.stringify(sorted(value))

/** The newest state in a file: entries, the leaf, the meta. The last line of a kind wins. */
export function replay(file) {
  const bytes = fs.readFileSync(file)
  const state = { entries: new Map(), leaf: null, meta: null, unreadable: [] }
  for (let at = 0; at < bytes.length; ) {
    let end = bytes.indexOf(10, at)
    if (end < 0) end = bytes.length
    const line = bytes.toString('utf8', at, end)
    at = end + 1
    if (!line.trim()) continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      state.unreadable.push(line)
      continue
    }
    if (record.type === 'meta') state.meta = record.meta
    else if (record.type === 'entry') state.entries.set(record.entry.id, record.entry)
    else if (record.type === 'leaf') state.leaf = record.entry_id
    else if (record.type === 'append') {
      state.entries.set(record.entry.id, record.entry)
      state.leaf = record.entry.id
      state.meta = record.meta
    } else if (record.type !== 'commit') state.unreadable.push(line)
  }
  return state
}

/** What differs between two states of one chat: the cut results, new entries, and everything that should not differ. */
export function compare(before, after) {
  const found = { cut: new Map(), added: [], wrong: [] }
  if (canonical(before.meta) !== canonical(after.meta)) found.meta = { before: before.meta, after: after.meta }
  if (before.leaf !== after.leaf) found.leaf = after.leaf
  if (before.unreadable.join('\n') !== after.unreadable.join('\n')) found.wrong.push('the lines that cannot be read differ')
  for (const [id, entry] of before.entries) {
    const now = after.entries.get(id)
    if (!now) {
      found.wrong.push(`${id} is gone`)
      continue
    }
    if (canonical(entry) === canonical(now)) continue
    const removed = now.message?.details?.output_removed
    const text = now.message?.content?.[0]?.text
    const fn = entry.message?.function_id
    if (!removed || now.message.content.length !== 1 || !text?.startsWith(`[Output of ${fn} removed to save disk space: was `)) {
      found.wrong.push(`${id} differs, and is no cut result`)
      continue
    }
    const rest = { ...now, message: { ...now.message, content: entry.message.content, details: entry.message.details } }
    if (canonical(rest) !== canonical(entry)) found.wrong.push(`${id}: more than the content and the details changed`)
    const bytes = Buffer.byteLength(JSON.stringify(entry.message.content)) + Buffer.byteLength(JSON.stringify(entry.message.details ?? null))
    if (removed.original_bytes !== bytes) found.wrong.push(`${id}: original_bytes ${removed.original_bytes}, was ${bytes}`)
    found.cut.set(id, { bytes, removed, text })
  }
  for (const id of after.entries.keys()) if (!before.entries.has(id)) found.added.push(id)
  return found
}
