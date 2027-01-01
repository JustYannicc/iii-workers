// A made-up model behind iii's own provider. It keeps every prompt, so the look can say what a model would have got.
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const LOG = process.argv[2]
const MAIL = 'Meeting moved to 3 pm\n\nHi Ada,\n\nour meeting tomorrow moves from 2 pm to 3 pm, in the same room. Please bring the numbers for the winter sale, so that we can decide on the prices together.\n\nSee you tomorrow'
const SHORT = 'Meeting moved to 3 pm\n\nHi Ada,\n\nour meeting tomorrow moves to 3 pm. Please bring the winter sale numbers.\n\nSee you'
const AGAIN = 'Tomorrow at 3 pm instead of 2\n\nHi Ada,\n\ncan we meet at 3 pm tomorrow instead of 2? Same room. Please bring the winter sale numbers.\n\nThank you'
createServer((request, response) => {
  let body = ''
  request.on('data', (part) => { body += part })
  request.on('end', () => {
    if (request.url.endsWith('/models')) return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'made-up-small', object: 'model' }] }))
    const asked = JSON.parse(body || '{}')
    const prompt = JSON.stringify(asked.messages ?? asked.input ?? '')
    appendFileSync(LOG, `${JSON.stringify({ url: request.url, asked })}\n`)
    const changes = prompt.includes('The previous draft:'), again = prompt.includes('wants another version'), style = prompt.includes('is a finished text')
    const answer = !prompt.includes('<draft>') ? 'Made-up title' : style ? 'Ada, meeting moved to 3, same room.' : changes ? (again ? AGAIN : SHORT) : MAIL
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const say = (data) => response.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)
      const text = prompt.includes('<draft>') ? `<draft>\n${answer}\n</draft>` : answer
      say({ choices: [{ index: 0, delta: { role: 'assistant', content: text } }] })
      say({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      say({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 20 } })
      say('[DONE]'); response.end()
    }, 1500)
  })
}).listen(27640, '127.0.0.1')
