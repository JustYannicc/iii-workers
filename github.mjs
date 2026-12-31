// A made-up GitHub worker: its list and its lookup. It has no relay, so no account is ever used.
import { registerWorker } from 'iii-sdk'
const repository = (nameWithOwner, description, pushedAt) => ({ nameWithOwner, url: `https://github.com/${nameWithOwner}`, description, pushedAt })
const all = [
  repository('acme/harbor', 'Tours, tickets and the timetable', '2026-12-30T10:00:00Z'),
  repository('acme/shop', 'The web shop and its checkout', '2026-12-29T10:00:00Z'),
  repository('octocat/Hello-World', 'My first repository on GitHub!', '2026-12-28T10:00:00Z'),
  repository('acme/garden', 'Which plant needs water, and when', '2026-12-20T10:00:00Z'),
]
const w = registerWorker(process.env.III_URL, { workerName: 'github' })
w.registerFunction('github::repo::list', async () => ({ value: all }))
w.registerFunction('github::repo::view', async ({ repo }) => { const one = all.find((r) => r.nameWithOwner.toLowerCase() === String(repo).toLowerCase()); if (!one) throw new Error('not found'); return { value: one } })
