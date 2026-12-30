// One line for each request the stand-in got: model, messages, tools, whether a picture is in it, and the end of the last message.
import { readFileSync } from 'node:fs'
for (const line of readFileSync(process.argv[2], 'utf8').trim().split('\n')) {
  const r = JSON.parse(line)
  console.log(r.model, r.messages?.length, (r.tools ?? []).length, JSON.stringify(r.messages ?? '').includes('"image"'), JSON.stringify(r.messages?.at(-1) ?? '').slice(0, 400))
}
