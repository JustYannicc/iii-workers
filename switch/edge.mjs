// The new form of the two rules picks the same elements as the old one, and a
// new neighbour of the whole chat no longer restyles the chat.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const { chromium } = createRequire(resolve('ade/web/package.json'))('@playwright/test')
const old=side=>`:not([data-markdown] :not(:${side}-child) *)`
const count={first:'nth-child',last:'nth-last-child'}
const now=side=>`:not(:is([data-markdown] *):${count[side]}(n+2) *)`
// What the first try did: enough only while nothing else asks for last children.
const order=side=>`:not(:is([data-markdown] *):not(:${side}-child) *)`
const rule=(side,edge)=>`.chat-prose [data-markdown] :is(li, .chat-prose-quote) > ${side==='first'?'p':''}:${side}-child${edge(side)}`
const browser=await chromium.launch()
try {
  const page=await browser.newPage()
  const same=await page.evaluate(rules=>{
    let seed=7
    const roll=n=>(seed=(seed*1103515245+12345)%2147483648)%n
    const tags=['p','ul','ol','blockquote','pre','div','strong']
    const fill=(parent,depth)=>{
      for(let n=1+roll(3);n>0;n--) {
        const el=document.createElement(/^[UO]L$/.test(parent.tagName)?'li':tags[roll(tags.length)])
        if(el.tagName==='BLOCKQUOTE') el.className='chat-prose-quote'
        if(depth>0 && !/^(P|STRONG|PRE)$/.test(el.tagName)) fill(el,depth-1)
        else el.textContent='x'
        parent.append(el)
      }
    }
    let picked=0,wrong=0
    for(let i=0;i<1500;i++) {
      document.body.innerHTML='<i></i><section class=chat-prose><div data-markdown></div><div data-markdown></div></section>'+(i%2?'<i></i>':'')
      for(const root of document.querySelectorAll('[data-markdown]')) fill(root,5)
      for(const [a,b] of rules) {
        const x=[...document.querySelectorAll(a)],y=[...document.querySelectorAll(b)]
        picked+=x.length
        if(x.length!==y.length || x.some((e,k)=>e!==y[k])) wrong++
      }
    }
    return {picked,wrong}
  },['first','last'].map(side=>[rule(side,old),rule(side,now)]))
  console.log('same elements:',same)
  assert.equal(same.wrong,0); assert.ok(same.picked>1000)
  const counts={}
  for(const [name,edge] of [['old',old],['order',order],['new',now]]) {
    await page.setContent('<style>main > :is(:first-child, :last-child, :only-child) { outline: 0 }'+['first','last'].map(s=>rule(s,edge)+'{margin:0}').join('')+'</style><main><section class=chat-prose>'+
      '<div data-markdown><ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul><p>c</p></div>'.repeat(500)+'</section></main>')
    const cdp=await page.context().newCDPSession(page), events=[]
    cdp.on('Tracing.dataCollected',({value})=>events.push(...value))
    await page.evaluate(()=>document.body.offsetHeight)
    await cdp.send('Tracing.start',{categories:'devtools.timeline',transferMode:'ReportEvents'})
    await page.evaluate(()=>{document.querySelector('main').append(document.createElement('i'));document.body.offsetHeight})
    const done=new Promise(r=>cdp.once('Tracing.tracingComplete',r))
    await cdp.send('Tracing.end'); await done
    counts[name]=Math.max(0,...events.filter(e=>e.name==='UpdateLayoutTree').map(e=>e.args?.elementCount ?? 0))
  }
  console.log('elements restyled when the chat gets a neighbour:',counts)
  assert.ok(counts.old>1000,'the old form should show the fault'); assert.ok(counts.order>1000,'another rule for last children should bring the fault back'); assert.ok(counts.new<50)
} finally { await browser.close() }
