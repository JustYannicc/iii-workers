import test from 'node:test'
import assert from 'node:assert/strict'
import {explain,evaluateProfile,mapper,guard,messages,summarize} from './switch-profile.mjs'
process.env.III_ENGINE_WS_URL=process.env.III_URL='ws://127.0.0.1:9'

test('mapped React caller, repeated frames, injected click, nested native work and idle',()=>{
  const map=mapper(()=>({version:3,names:['ConversationRow','render'],sources:[
    '../../src/components/sidebar/ConversationRow.tsx','../../node_modules/react-dom/index.js'
  ],mappings:'AAIAA;ACJAC'}))
  const node=(id,functionName,children=[],lineNumber=-1)=>({id,children,callFrame:{
    url:lineNumber<0?'':'http://example.invalid/assets/a.js',functionName,lineNumber,columnNumber:0}})
  const profile={nodes:[node(1,'(root)',[2,5,6,7]),node(2,'evaluate',[3]),node(3,'a',[4],0),
    node(4,'b',[],1),node(5,'(program)'),node(6,'(idle)'),node(7,'(unresolved)')],
    startTime:0,endTime:16000,samples:[2,3,4,5,6,7],timeDeltas:[1000,2000,3000,7000,2000,1000]}
  profile.nodes[1].callFrame.lineNumber=296 // injected code: a line, no address
  const cpu=evaluateProfile(profile,map,[{name:'UpdateLayoutTree',ts:6000,dur:5000},{name:'Layout',ts:7000,dur:2000}])
  assert.equal(cpu.sampleMs,16)
  assert.deepEqual(cpu.parts['chat list'],{self:5,total:5})
  assert.deepEqual(cpu.parts.React,{self:0,total:3})
  assert.deepEqual(cpu.parts['the measuring itself'],{self:1,total:6})
  assert.equal(cpu.parts.style.self,3)
  assert.equal(cpu.parts.layout.self,2)
  assert.equal(cpu.parts['program remainder'].self,2)
  assert.equal(cpu.parts.idle.self,2)
  assert.equal(cpu.parts['not assigned'].self,1)
  for(const group of [cpu.parts,cpu.files,cpu.functions])
    assert.equal(Object.values(group).reduce((s,r)=>s+r.self,0),16)
  assert.equal(cpu.functions['ConversationRow src/components/sidebar/ConversationRow.tsx:5'].total,5)
  const summary=summarize(Array.from({length:6},(_,shown)=>({cpu,shown,quiet:600})))
  assert.equal(summary.shown,2.5)
  assert.equal(summary.parts['chat list'].share,31.25)
  assert.equal(evaluateProfile(profile,map,[],500,12000).sampleMs,11.5)
})
test("the browser's own calls count for whoever makes them",()=>{
  const map=mapper(()=>({version:3,names:['ConversationRow'],sources:[
    '../../src/components/sidebar/ConversationRow.tsx'],mappings:'AAIAA'}))
  const node=(id,functionName,url='',lineNumber=-1,children=[])=>({id,children,callFrame:{url,functionName,lineNumber,columnNumber:0}})
  const profile={nodes:[node(1,'(root)','',-1,[2,4]),node(2,'a','http://example.invalid/assets/a.js',0,[3]),node(3,'get scrollTop'),
    node(4,'(anonymous)','',235,[5]),node(5,'postMessage')],startTime:0,endTime:5000,samples:[3,5],timeDeltas:[3000,2000]}
  const cpu=evaluateProfile(profile,map)
  assert.equal(cpu.parts['chat list'].self,3)
  assert.equal(cpu.parts['the measuring itself'].self,2)
  assert.ok(Object.keys(cpu.functions).some(f=>f.startsWith('get ← ')||f.startsWith('get scrollTop ← ')))
})
test('fixture counts, paired outputs and reserved ports',()=>{
  assert.equal(messages('small-a').length,6)
  assert.equal(messages('small-b').length,4)
  assert.ok(JSON.stringify(messages('small-a')).length>99000)
  const rows=messages('long-a')
  const calls=rows.flatMap(r=>r.content.filter(c=>c.type==='function_call').map(c=>c.id))
  assert.equal(calls.length,600)
  assert.equal(rows.length,900)
  assert.deepEqual(rows.filter(r=>r.role==='function_result').map(r=>r.function_call_id),calls)
  for(const port of [3113,49134]) assert.throws(()=>guard({III_URL:'ws://example.invalid:'+port+'/'}))
})

test('a long style pass names what asked for it, up to the moment the chat is shown',()=>{
  const style=(ts,dur)=>({name:'UpdateLayoutTree',ts,dur,args:{elementCount:900}})
  const asked=ts=>({name:'StyleRecalcInvalidationTracking',ts,args:{data:{reason:'Inline CSS style declaration was mutated',nodeName:'DIV',
    stackTrace:[{functionName:'floor',url:'http://example.invalid/assets/a.js',lineNumber:3,columnNumber:9}]}}})
  const lines=explain([{name:'switch-start',ts:0},asked(1000),style(2000,500),asked(3000),asked(3100),style(4000,40000),
    asked(60000),style(61000,40000)],50,frame=>({fn:frame.functionName+':'+frame.lineNumber}))
  assert.equal(lines.length,2)
  assert.match(lines[0],/UpdateLayoutTree at 4 ms took 40.0 ms, elements 900/)
  assert.match(lines[1],/2x StyleRecalc \| Inline CSS style declaration was mutated \| DIV \| by floor:2 \[a.js:3:9\]/)
})
