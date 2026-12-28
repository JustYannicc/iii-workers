// tiny MCP client for my scratch engine only
const url='http://127.0.0.1:49714/mcp'; let sid, n=0
export async function rpc(method, params, note){
  const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...(sid?{'mcp-session-id':sid}:{})},body:JSON.stringify({jsonrpc:'2.0',...(note?{}:{id:++n}),method,params})})
  sid=r.headers.get('mcp-session-id')??sid; const t=await r.text(); if(!t) return {http:r.status}
  try{return JSON.parse(t)}catch{const d=t.split('\n').find(l=>l.startsWith('data:')); return d?JSON.parse(d.slice(5)):{http:r.status,t}}
}
export const tool=async(name,args)=>{const r=await rpc('tools/call',{name,arguments:args}); return r.result?{err:r.result.isError,text:r.result.content?.map(c=>c.text).join('\n')}:r}
export const call=(f,payload)=>tool('iii_call',{function_id:f,payload})
export const start=async()=>{const i=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'outside-try',version:'0'}}); await rpc('notifications/initialized',{},true); return i}
