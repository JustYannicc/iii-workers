import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module'
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir, loadavg, availableParallelism } from 'node:os'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'

const web = resolve('ade/web')
const requireWeb = createRequire(web + '/package.json')
const measuring = 'the measuring itself'
const rules = [
  ['React', /node_modules\/(react(?:-dom)?|scheduler)\//i],
  ['chat list', /sidebar|conversationrow|threadrow|conversation-list/i],
  ['Markdown and highlighting', /markdown|shiki|highlight|hast-|remark|rehype|micromark|mdast|codeblock|prism|katex/i],
  ['tool calls', /toolcall|functioncall|function-call|tool[-/]|toolrow|toolresult|fcall/i],
  ['composer', /composer|lexical|promptinput/i],
  ['side panel', /chatcontextpanel|context-items|aside|sidepanel|right-panel|inspector|\/panels?\//i],
  ['workspace and tabs', /workspace|tabstrip|tabs\b|splitpane/i],
  ['engine and JSON', /iii-(browser-)?sdk|iii-client|engine|websocket|rpc-client/i],
  ['state', /sessions\/|use-conversation|reducer|entry-mapper|conversation-store/i],
  ['messages and window', /messagelist|message\.tsx|message[-/]|messagerow|transcript|virtual|chatview|chatmessage/i],
]
const browser = { UpdateLayoutTree:'style', RecalculateStyles:'style', Layout:'layout',
  Paint:'paint', PrePaint:'paint', PaintImage:'paint', CompositeLayers:'compositing',
  Layerize:'compositing', Commit:'compositing', UpdateLayerTree:'compositing',
  ParseHTML:'parsing', ParseAuthorStyleSheet:'parsing', 'v8.parseOnBackground':'parsing',
  'v8.compile':'parsing', 'V8.CompileCode':'parsing' }
// --why: what made the browser work out styles and layout again.
const why = process.argv.includes('--why')
const causes = ['StyleRecalcInvalidationTracking','StyleInvalidatorInvalidationTracking',
  'ScheduleStyleInvalidationTracking','LayoutInvalidationTracking']
export const parts = [...rules.map(([p])=>p), ...new Set(Object.values(browser)),
  'program remainder','garbage collection','idle',measuring,'not assigned']

function library() {
  const name = '@jridgewell/trace-mapping'
  try { return requireWeb(name) } catch {}
  for (const root of ['node_modules/.pnpm', web+'/node_modules/.pnpm']) {
    try {
      const dir = readdirSync(root).find(s=>s.startsWith('@jridgewell+trace-mapping@'))
      if (dir) return requireWeb(resolve(root,dir,'node_modules',name))
    } catch {}
  }
  throw Error('trace-mapping missing from pnpm installation')
}

export function mapper(readMap) {
  const { TraceMap, originalPositionFor } = library()
  const cache = new Map(), lines = new Map()
  return frame => {
    const { url, functionName:name, lineNumber, columnNumber } = frame
    const path = /^https?:\/\//.test(url) ? new URL(url).pathname : url
    if (!cache.has(path)) {
      const source = path.endsWith('.js') && readMap(path)
      cache.set(path,source ? new TraceMap(source) : null)
    }
    const map = cache.get(path)
    const pos = map && lineNumber >= 0 && columnNumber >= 0 &&
      originalPositionFor(map,{line:lineNumber+1,column:columnNumber})
    const file = pos?.source?.replace(/^(\.\.\/)+/,'').replace(/^.*node_modules\//,'node_modules/') || path || '(no URL)'
    const line = pos?.line || lineNumber+1
    const original = pos?.source && map.sourcesContent?.[map.sources.indexOf(pos.source)]
    let inferred
    if (original && (!pos.name || pos.name.length < 3)) {
      // Function-start mappings often land on a declaration's punctuation.
      if (!lines.has(file)) lines.set(file,original.split('\n'))
      const lineText = lines.get(file)[line-1] || ''
      inferred = lineText.match(/(?:function\s+|(?:const|let)\s+)([\w$]+)/)?.[1]
    }
    const fn = inferred || pos?.name || name || '(anonymous)'
    let part = rules.find(([,re])=>re.test(file))?.[0] || 'not assigned'
    if (name==='(idle)') part='idle'
    else if (name==='(garbage collector)') part='garbage collection'
    else if (name==='(program)') part='program remainder'
    else if (/^JSON\.(parse|stringify)$/.test(name)) part='engine and JSON'
    // Injected code has no address but a line; the browser's own functions have neither.
    else if (!url && lineNumber>=0 || /playwright|__pw|_global\.<computed>|messageToData|switchProbe/i.test(url+' '+name)) part=measuring
    const native=part==='not assigned' && !url && lineNumber<0 && !/^\((root|program|idle|garbage collector)\)$/.test(name)
    return {file,fn:fn+' '+file+':'+line,part,native,mapped:!!pos?.source}
  }
}

// Only split native (program) intervals. Nested timeline events take precedence.
export function evaluateProfile(profile, map, events=[], start=profile.startTime, end=profile.endTime) {
  const frames=new Map(), parent=new Map()
  for (const node of profile.nodes) {
    frames.set(node.id,map(node.callFrame))
    for (const id of node.children||[]) parent.set(id,node.id)
  }
  const output={functions:{},files:{},parts:{},sampleMs:0,mappedMs:0}
  const stacks=new Map()
  function stack(id) {
    if (stacks.has(id)) return stacks.get(id)
    const list=[]
    for (let i=id;i!=null;i=parent.get(i)) {
      const frame=frames.get(i)
      if (frame && !frame.fn.startsWith('(root) ')) list.push(frame)
    }
    if (!list.length) list.push({part:'not assigned',file:'(unknown)',fn:'(unknown)'})
    stacks.set(id,list)
    return list
  }
  function add(list,us) {
    if (us<=0) return
    const ms=us/1000
    output.sampleMs+=ms
    let leaf=list[0]
    // `scrollTop`, `appendChild` and the like belong to whoever calls them.
    if (leaf.native) {
      const caller=list.find(f=>!f.native)
      if (caller) leaf={...caller,fn:leaf.fn.split(' ')[0]+' ← '+caller.fn}
    }
    if (leaf.mapped) output.mappedMs+=ms
    if (leaf.part==='React') {
      const caller=list.find(f=>f.part!=='React' && f.part!==measuring && f.mapped)
      if (caller) leaf={...caller,fn:caller.fn+' ← React'}
    }
    for (const key of ['functions','files','parts']) {
      const field={functions:'fn',files:'file',parts:'part'}[key]
      const seen=new Set()
      for (const frame of [leaf,...list]) {
        const label=frame[field]
        if (seen.has(label)) continue
        seen.add(label)
        const row=output[key][label]??={self:0,total:0}
        row.total+=ms
        if (frame===leaf) row.self+=ms
        if (key==='functions') row.part=frame.part
      }
    }
  }
  const spans=events.filter(e=>Object.hasOwn(browser,e.name)&&e.dur>0).sort((a,b)=>a.ts-b.ts||b.dur-a.dur)
  let t=profile.startTime, cursor=0, active=[]
  for (const [i,id] of profile.samples.entries()) {
    const a=Math.max(start,t)
    t+=profile.timeDeltas[i]
    const b=Math.min(t,end)
    if (a>=b) continue
    const list=stack(id)
    if (list[0].part!=='program remainder') {add(list,b-a);continue}
    while (cursor<spans.length && spans[cursor].ts<b) active.push(spans[cursor++])
    active=active.filter(e=>e.ts+e.dur>a)
    const cuts=[a,b,...active.flatMap(e=>[e.ts,e.ts+e.dur]).filter(x=>x>a&&x<b)].sort((x,y)=>x-y)
    for(let j=1;j<cuts.length;j++) {
      const x=cuts[j-1], event=active.findLast(e=>e.ts<=x && x<e.ts+e.dur)
      add(event?[{part:browser[event.name],fn:event.name+' (timeline):0',file:'(timeline)'},...list]:list,cuts[j]-x)
    }
  }
  return output
}

export function median(values) {
  const v=values.toSorted((a,b)=>a-b)
  return (v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2
}
export function summarize(rows) {
  const med=f=>median(rows.map(f))
  const summary={shown:med(r=>r.shown),quiet:med(r=>r.quiet),parts:{}}
  for(const part of parts) {
    const self=r=>r.cpu.parts[part]?.self||0
    const times=new Map()
    for (const r of rows) for(const [fn,v] of Object.entries(r.cpu.functions))
      if(v.part===part && v.self) times.set(fn,(times.get(fn)||0)+v.self)
    summary.parts[part]={self:med(self),total:med(r=>r.cpu.parts[part]?.total||0),
      share:med(r=>100*self(r)/r.cpu.sampleMs),
      top:[...times].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([fn,sum])=>({fn,mean:sum/rows.length}))}
  }
  return summary
}

const ids=['small-a','small-b','long-a','long-b']
export function messages(id) {
  const long=id.startsWith('long')
  const count=long?300:id==='small-a'?6:id==='small-b'?4:2
  const result=[]
  const text=text=>({type:'text',text})
  const table='\n\n|item|count|\n|---|---:|\n|maple|8|\n|pine|3|\n\n'
  const code=['js\nconst size = 8','python\nprint(8)','rust\nfn size() -> u8 { 8 }','diff\n-old\n+new']
  function push(role,content,fields={}) {
    result.push({role,content,timestamp:1700000000000+result.length,...fields})
  }
  for(let i=0;i<count/2;i++) {
    push('user',[text('Check sample '+id+' '+i)])
    const calls=long?Array.from({length:4},(_,j)=>({type:'function_call',id:id+'-'+i+'-'+j,
      function_id:'shell::exec',arguments:{command:'echo sample-'+j}})):[]
    let body='Sample '+id+' '+i
    if(long || (id==='small-a' && i===2)) body+=table+'- one\n- two\n\n~~~'+code[i%4]+'\n~~~\n\n'
    if(!long && id==='small-a' && i===2) body+='Maple and pine grow here. '.repeat(3840)
    push('assistant',[text(body),...calls],{provider:'fixture',model:'fixture',stop_reason:long?'function_call':'end'})
    for(const c of calls) push('function_result',[text(('sample '+c.id+' passed\n').repeat(120))],
      {function_call_id:c.id,function_id:c.function_id,is_error:false})
  }
  return result
}

async function seed(worker) {
  const call=(function_id,payload)=>worker.call({function_id,payload,timeoutMs:30000})
  // The manager logs readiness just after queuing registrations.
  for (let i=0;;i++) {
    try { await call('session::ensure',{session_id:'sample-0',title:'sample-0'}); break }
    catch (error) { if (i>=30) throw error; await sleep(100) }
  }
  for(const session_id of [...Array.from({length:200},(_,i)=>'sample-'+i),...ids.toReversed()]) {
    await call('session::ensure',{session_id,title:session_id})
    const rows=messages(session_id)
    for(let i=0;i<rows.length;i+=60) {
      const batch=rows.slice(i,i+60)
      const answer=await call('session::append-many',{session_id,messages:batch})
      if(answer.entry_ids.length!==batch.length) throw Error('Incomplete fixture')
    }
  }
}

export function guard(env) {
  for(const [key,value] of Object.entries(env))
    if(/^(III_|COLD_START_|ADE_|VITE_)/.test(key) && /(?:^|:)(49134|3113)(?:\D|$)/.test(value))
      throw Error('Reserved port in '+key)
}

// Keep the stack's child ownership, readiness checks and throwaway HOME.
// Its optional sessions mode bypasses the fixture workers on newer builds.
export function adapt(source) {
  const port='return (server.address() as net.AddressInfo).port'
  const ready='closers.push(() => worker.shutdown())'
  if(!source.includes(port)||!source.includes(ready)) throw Error('Unknown cold-start stack')
  return source.replace(port,`
    const bound = (server.address() as net.AddressInfo).port
    if ([49134,3113].includes(bound)) { server.close(); throw Error('Reserved port') }
    return bound`).replace(ready,ready+`
    await start('session-manager', options.managerBin, ['--url', engineUrl])
    await listening('session-manager', 'session-manager ready')
    await options.seed(worker)`)
}

async function boot(logDir) {
  const base=pathToFileURL(web+'/e2e/stress/').href
  const hook=registerHooks({
    resolve(specifier,context,next) {
      if(context.parentURL===base+'cold-start-stack.ts' && specifier==='./cold-start-fixture') specifier+='.ts'
      return next(specifier,context)
    },
    load(url,context,next) {
      if(!['cold-start-stack.ts','cold-start-fixture.ts'].some(name=>url===base+name)) return next(url,context)
      let source=readFileSync(fileURLToPath(url),'utf8')
      if(url.endsWith('stack.ts')) source=adapt(source)
      return {shortCircuit:true,format:'module',source:stripTypeScriptTypes(source)}
    }
  })
  try {
    const {startColdStartStack}=await import(base+'cold-start-stack.ts')
    const {FIXTURE_SCRIPTS}=await import(base+'cold-start-fixture.ts')
    const bin=key=>resolve(process.env[key])
    const stack=await startColdStartStack({engineBin:bin('III_ENGINE_BIN'),adeBin:bin('COLD_START_ADE_BIN'),
      managerBin:bin('COLD_START_SESSION_MANAGER_BIN'),logDir,seed})
    return {stack,expected:FIXTURE_SCRIPTS}
  } finally { hook.deregister() }
}

function switchProbe(id) {
  const row=document.querySelector('[data-conversation-id="'+id+'"]')
  if(!row) throw Error('Missing chat '+id)
  const tasks=[]
  let last=0,shown=null
  let changed=''
  const mutations=new MutationObserver(records=>{
    last=performance.now()
    const el=records.at(-1).target
    const near=(el.nodeType===1?el:el.parentElement)?.closest('[class],[data-slot],[id]')
    changed=Math.round(last-start)+' ms '+records.at(-1).type+' '+(near?near.tagName+'.'+String(near.getAttribute('class')||'').slice(0,80):'')
  })
  mutations.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true})
  const collect=entries=>{
    for(const e of entries) if(e.startTime+e.duration>start) {
      tasks.push({start:e.startTime-start,duration:e.duration})
      last=Math.max(last,e.startTime+e.duration)
    }
  }
  const observer=new PerformanceObserver(list=>collect(list.getEntries()))
  observer.observe({type:'longtask'})
  const commits=window.switchCommits
  performance.mark('switch-start')
  const start=performance.now()
  row.click()
  return new Promise((resolve,reject)=>{
    function switchProbeFrame() {
      collect(observer.takeRecords())
      if(shown===null) {
        const list=document.querySelector('[data-chat-session-id="'+id+'"] [data-message-list]:not([data-transcript-opening])')
        if(list) {
          const box=list.getBoundingClientRect()
          for(const item of list.querySelectorAll('[data-message-row]')) {
            const r=item.getBoundingClientRect()
            if(r.width && r.height && r.right>Math.max(0,box.left) && r.left<Math.min(innerWidth,box.right)
              && r.bottom>Math.max(0,box.top) && r.top<Math.min(innerHeight,box.bottom)
              && item.checkVisibility({visibilityProperty:true,opacityProperty:true})) {
              last=performance.now()
              shown=last-start
              break
            }
          }
        }
      }
      const now=performance.now()
      // Some versions change something for seconds: what counts is the first 3 s.
      const isQuiet=now-last>=500
      if(shown!==null && (isQuiet || now-start-shown>=3000)) {
        performance.mark('switch-end')
        mutations.disconnect()
        observer.disconnect()
        resolve({shown,quiet:now-start,isQuiet,changed,tasks,longTaskMs:tasks.reduce((s,t)=>s+t.duration,0),
          commits:window.switchRenderer?window.switchCommits-commits:null})
      } else if(now-start>30000) reject(Error('Switch timed out '+id+' shown='+shown+' last mutation/task='+Math.round(last-start)))
      else requestAnimationFrame(switchProbeFrame)
    }
    requestAnimationFrame(switchProbeFrame)
  })
}

function network(cdp) {
  let counts
  for(const direction of ['Sent','Received']) cdp.on('Network.webSocketFrame'+direction,({response})=>{
    if(!counts) return
    const data=response.payloadData
    const size=Buffer.byteLength(data,response.opcode===2?'base64':'utf8')
    const counter=counts[direction]
    counter.frames++
    counter.bytes+=size
    if(response.opcode!==1) return
    let m
    try { m=JSON.parse(data) } catch {return}
    if(m.type===(direction==='Sent'?'invokefunction':'invocationresult')) {
      counter.calls++
      counter.callBytes+=size
    }
  })
  const empty=()=>({frames:0,bytes:0,calls:0,callBytes:0})
  return on=>{
    const old=counts
    counts=on?{Sent:empty(),Received:empty()}:null
    return old
  }
}

async function measure(page,cdp,id,net,map) {
  const send=(name,args)=>cdp.send(name,args)
  const events=[]
  const record=({value})=>{
    for(const {name,ts,dur,pid,tid,cat,ph,args} of value)
      if(name.startsWith('switch-')||Object.hasOwn(browser,name)||causes.includes(name))
        events.push({name,ts,dur,pid,tid,cat,ph,...(why&&{args})})
  }
  cdp.on('Tracing.dataCollected',record)
  const categories=['devtools.timeline','blink.user_timing']
  await send('Tracing.start',{transferMode:'ReportEvents',...(why
    ?{traceConfig:{recordMode:'recordAsMuchAsPossible',includedCategories:[...categories,
      'disabled-by-default-devtools.timeline.invalidationTracking','disabled-by-default-devtools.timeline.stack']}}
    :{categories:categories.join()})})
  const metrics=async()=>Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))
  await send('Profiler.start')
  const before=await metrics()
  net(true)
  const result=await page.evaluate(switchProbe,id)
  result.network=net(false)
  const after=await metrics()
  const {profile}=await send('Profiler.stop')
  const done=once(cdp,'Tracing.tracingComplete')
  await send('Tracing.end')
  const [completion]=await done
  cdp.off('Tracing.dataCollected',record)
  const start=events.find(e=>e.name==='switch-start')
  const end=events.find(e=>e.name==='switch-end')
  if(!start||!end||completion.dataLossOccurred) throw Error('Incomplete timeline')
  const timeline=events.filter(e=>e.pid===start.pid&&e.tid===start.tid)
  const cpu=evaluateProfile(profile,map,timeline,start.ts,end.ts)
  if(!cpu.sampleMs) throw Error('No CPU samples inside switch marks')
  const delta=name=>name in after?1000*(after[name]-before[name]):null
  // Performance.getMetrics has no PaintDuration in most Chromium builds.
  const paints=timeline.filter(e=>e.name==='Paint'&&e.dur).sort((a,b)=>a.ts-b.ts)
  let until=start.ts,paint=0
  for(const e of paints) {
    paint+=Math.max(0,Math.min(end.ts,e.ts+e.dur)-Math.max(until,e.ts))
    until=Math.max(until,e.ts+e.dur)
  }
  const durations={script:delta('ScriptDuration'),style:delta('RecalcStyleDuration'),layout:delta('LayoutDuration'),
    paint:delta('PaintDuration')??paint/1000,task:delta('TaskDuration')}
  return {...result,id,durations,cpu,profile,timeline:timeline.sort((a,b)=>a.ts-b.ts)}
}

/** Each long style or layout pass until the chat is shown, and what asked for it. */
export function explain(timeline,shown,map) {
  const t0=timeline.find(e=>e.name==='switch-start').ts
  const lines=[]
  let since=[]
  for(const e of timeline) {
    if(e.ts>t0+shown*1000) break
    if(causes.includes(e.name)) { since.push(e); continue }
    if(e.name!=='UpdateLayoutTree' && e.name!=='Layout') continue
    if(e.dur>=3000) {
      lines.push('  '+e.name+' at '+Math.round((e.ts-t0)/1000)+' ms took '+(e.dur/1000).toFixed(1)+' ms, elements '+
        (e.args?.elementCount ?? e.args?.beginData?.dirtyObjects ?? '?'))
      if(e.name==='UpdateLayoutTree') {
        const counts=new Map()
        for(const {name,args} of since) {
          const d=args?.data ?? {}
          const at=(d.stackTrace ?? []).slice(0,6).map(f=>map({...f,lineNumber:f.lineNumber-1,columnNumber:f.columnNumber-1}).fn)
          const key=[name.replace('InvalidationTracking',''),d.reason,d.extraData,d.nodeName,d.changedClass,d.changedAttribute,
            d.changedId,d.changedPseudo,d.selectorPart,at.length&&'by '+at.join(' < ')+' ['+d.stackTrace[0].url.split('/').pop()+':'+d.stackTrace[0].lineNumber+':'+d.stackTrace[0].columnNumber+']'].filter(Boolean).join(' | ')
          counts.set(key,(counts.get(key) ?? 0)+1)
        }
        for(const [key,n] of [...counts].sort((a,b)=>b[1]-a[1]).slice(0,25)) lines.push('      '+n+'x '+key.slice(0,900))
      }
    }
    if(e.name==='UpdateLayoutTree') since=[]
  }
  return lines
}

function table(result) {
  const lines=[result.version+' — median ms and share of sampled time including idle. Top functions by mean self ms.']
  for(const r of result.runs) {
    const s=r.summary
    lines.push('\n'+r.label+'  shown '+s.shown.toFixed(1)+' ms  quiet '+s.quiet.toFixed(1)+' ms',
      'load (1/5/15 min) '+r.before.join('/')+' → '+r.after.join('/')+' on '+result.cpus+' CPUs',
      'part'.padEnd(28)+'    self    total   share   top functions')
    if(!r.routed && s.parts[measuring].share>5) lines.push('WARNING: measurement overhead above 5%')
    for(const [name,p] of Object.entries(s.parts)) lines.push(name.padEnd(28)+p.self.toFixed(1).padStart(8)+
      p.total.toFixed(1).padStart(9)+p.share.toFixed(1).padStart(7)+'%   '+p.top.map(f=>f.mean.toFixed(2)+' '+f.fn).join(' | '))
  }
  return lines.join('\n')+'\n'
}

async function run(browser,stack,expected,map,result,rate,routed) {
  const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'dark'})
  try {
    const page=await context.newPage()
    if(routed) await page.routeWebSocket(/.*/,ws=>{
      const s=ws.connectToServer()
      ws.onMessage(m=>s.send(m))
      s.onMessage(m=>ws.send(m))
    })
    await page.addInitScript(()=>{
      window.switchCommits=0
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,
        inject(){window.switchRenderer=true;return 1},
        onCommitFiberRoot(){window.switchCommits++},onCommitFiberUnmount(){},onPostCommitFiberRoot(){}}
    })
    const cdp=await context.newCDPSession(page)
    for(const domain of ['Network','Performance','Profiler']) await cdp.send(domain+'.enable')
    await cdp.send('Profiler.setSamplingInterval',{interval:200})
    const net=network(cdp)
    await page.goto(stack.url,{timeout:60000})
    await page.waitForFunction(n=>window.__coldStart?.length>=n,expected,{timeout:60000})
    await page.locator('[data-conversation-id="long-b"]').first().waitFor({state:'visible'})
    await page.waitForFunction(()=>navigator.serviceWorker.getRegistration().then(r=>!!r?.active),null,{timeout:20000})
    await stack.idle()
    if(!await page.evaluate(()=>document.documentElement.dataset.theme==='dark')) throw Error('Expected dark theme')
    await cdp.send('Emulation.setCPUThrottlingRate',{rate})
    const open=id=>page.evaluate(switchProbe,id)
    for(const id of routed?[ids[1],ids[0]]:[ids[1],ids[2],ids[3],ids[0]]) await open(id)
    const cases=[['small-small',0,1],['long-long',2,3],['small-long',0,2]]
    for(const [name,a,b] of why?cases.slice(1,2):routed?cases.slice(0,1):cases) {
      if(a!==0 || name==='small-long') await open(ids[a])
      const label=routed?'the same, listened in':rate+'× '+name
      console.log(label)
      const before=loadavg(), rows=[]
      for(let i=0;i<(why?2:6);i++) {
        const {timeline,...row}=await measure(page,cdp,ids[i%2?a:b],net,map)
        row.traceOffset=result.traceEvents.length
        row.traceCount=timeline.length
        for(const event of timeline) result.traceEvents.push(event)
        rows.push(row)
        console.log('  shown '+Math.round(row.shown)+' end '+Math.round(row.quiet)+(row.isQuiet?' quiet':' STILL CHANGING: '+row.changed)+' long tasks '+Math.round(row.longTaskMs)+' commits '+row.commits)
        if(why) console.log(explain(timeline,row.shown,map).join('\n'))
        await sleep(3000)
      }
      if(!rows.some(r=>r.cpu.mappedMs)) throw Error('No source-mapped samples in '+label)
      result.runs.push({label,rate,routed,before,after:loadavg(),rows,summary:summarize(rows)})
    }
  } finally { await context.close() }
}

async function main() {
  guard(process.env)
  process.env.III_ENGINE_WS_URL=process.env.III_URL='ws://127.0.0.1:9'
  if(process.env.VITE_ENGINE_WS_URL) throw Error('Use the built-in socket proxy')
  const {chromium}=requireWeb('@playwright/test')
  const maps=mapper(path=>{
    if(!/^\/assets\/[\w.-]+\.js$/.test(path)) return
    try {return readFileSync(web+'/dist'+path+'.map','utf8')} catch {return}
  })
  const result={version:execFileSync('git',['rev-parse','--short=12','HEAD'],{encoding:'utf8'}).trim(),
    cpus:availableParallelism(),runs:[],traceEvents:[]}
  const dir=mkdtempSync(tmpdir()+'/switch-')
  let stack,browser
  try {
    const started=await boot(dir)
    stack=started.stack
    guard({ADE_URL:stack.url})
    browser=await chromium.launch()
    const save=()=>{
      writeFileSync('switch-profile.txt',table(result))
      writeFileSync('switch-profile.json',JSON.stringify(result))
    }
    for(const rate of why?[4]:[1,4]) { await run(browser,stack,started.expected,maps,result,rate,false); save() }
    if(process.argv.includes('--route-websocket')) { await run(browser,stack,started.expected,maps,result,1,true); save() }
    console.log(table(result))
  } finally {
    try {await browser?.close()} finally {
      await stack?.stop()
      rmSync(dir,{recursive:true,force:true})
    }
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const timeout=setTimeout(()=>{console.error('Measurement deadline exceeded');process.exit(1)},1500000)
  try {await main()} catch(error) {console.error(error.message);process.exitCode=1} finally {clearTimeout(timeout)}
}
