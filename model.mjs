// Only fixed tool calls. The parent delegates, the child writes, and the
// follow-up gets a reply only if the saved history reached the model.
import { createServer } from 'node:http'
let seq = 0
function reply({messages, tools = []}) {
  const at = messages.findLastIndex(m => m.role === 'user')
  const said = JSON.stringify(messages[at]?.content ?? '')
  const text = content => ({role:'assistant', content})
  if (said.includes('continue-32')) {
    return text(JSON.stringify(messages.slice(0,at)).includes('delegate-ticking-32')
      ? 'history-retained-32' : 'missing history')
  }
  if (messages.slice(at+1).some(m => m.role === 'tool')) return text('Waiting for the writer.')
  const call = (name, args) => {
    const tool = tools.find(t => t.function.name === name)?.function
    if (!tool) throw new Error('Missing ' + name + ' in ' + tools.map(t => t.function.name))
    const input = tool.parameters?.properties?.request ? { request:args } : args
    console.log('Model asks for', name, input)
    const fn = {name, arguments:JSON.stringify(input)}
    return {role:'assistant',tool_calls:[{index:0,id:'fixed_'+ ++seq,type:'function',function:fn}]}
  }
  if (said.includes('child-write-32')) {
    const name = tools.some(t => t.function.name === 'shell') ? 'shell' : 'bash'
    return call(name, {action:'run', command:'for i in $(seq 1 45); do echo tick >> ticks; sleep 1; done'})
  }
  if (said.includes('delegate-ticking-32')) {
    return call('subagent', {action:'message',agent:'writer',message:'child-write-32'})
  }
  return text('Done.')
}
const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }

function answer(response, asked) {
  const message = reply(asked)
  const finish_reason = message.tool_calls ? 'tool_calls' : 'stop'
  const base = { id: 'told', created: 1, model: 'm' }
  if (!asked.stream) {
    response.writeHead(200, { 'content-type': 'application/json' })
    const choices = [{ index: 0, message, finish_reason }]
    return response.end(JSON.stringify({ ...base, object: 'chat.completion', choices, usage }))
  }
  const chunk = (choices, more) => `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...more })}\n\n`
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write(chunk([{ index: 0, delta: message, finish_reason: null }]))
  response.write(chunk([{ index: 0, delta: {}, finish_reason }]))
  response.end(`${chunk([], { usage })}data: [DONE]\n\n`)
}

const server = createServer((request, response) => {
  let body = ''
  request.on('data', (data) => (body += data))
  request.on('end', () => {
    if (request.method === 'POST') return answer(response, JSON.parse(body))
    response.end(JSON.stringify({ object: 'list', data: [{ id: 'm', object: 'model' }] }))
  })
})
server.listen(Number(process.env.TOLD_MODEL_PORT), '127.0.0.1')
