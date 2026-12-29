// What a page nobody looks at costs, by the way it is put to rest. Each trial has a fresh browser and profile.
import {spawn, execFileSync} from 'node:child_process'
import {existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, appendFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {inflateSync} from 'node:zlib'
process.env.III_ENGINE_WS_URL = process.env.III_URL = 'ws://127.0.0.1:9'
const home = process.env.HOME
const chrome = process.env.CHROME || home+'/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'
const here = import.meta.dirname
const headed = process.env.HEADED === '1'
const worker = 'browser/src/chromium/provider/reply.rs'
const flags = existsSync(worker) ? readFileSync('browser/src/chromium/provider/reply.rs','utf8').split('pub const DEFAULT_ARGS:')[1].split('];')[0] : ''
const defaults = flags ? Array.from(flags.matchAll(/\(\s*"([^"]+)",\s*&\[([^\]]*)\],?\s*\)/g), ([,key,list]) =>
    '--'+key+(list ? '='+list.replaceAll(/[" ]/g,'') : '')) : [
    '--disable-background-networking','--enable-features=NetworkService,NetworkServiceInProcess',
    '--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-breakpad',
    '--disable-client-side-phishing-detection','--disable-component-extensions-with-background-pages',
    '--disable-default-apps','--disable-dev-shm-usage','--disable-features=TranslateUI','--disable-hang-monitor',
    '--disable-ipc-flooding-protection','--disable-popup-blocking','--disable-prompt-on-repost',
    '--disable-renderer-backgrounding','--disable-sync','--force-color-profile=srgb','--metrics-recording-only',
    '--no-first-run','--enable-automation','--password-store=basic','--use-mock-keychain',
    '--enable-blink-features=IdleDetection','--lang=en_US'
]
if (defaults.length !== 24) throw Error('Check chromiumoxide defaults')
const hz = Number(execFileSync('getconf',['CLK_TCK']))
// Count live descendants and time of waited-for descendants. No global process-name matching.
function cpu(pid) {
    const seen = new Set()
    function ticks(pid) {
        if (seen.has(pid)) return 0
        seen.add(pid)
        const dir = '/proc/'+pid
        let total = 0
        try {
            const stat = readFileSync(dir+'/stat','utf8').split(') ').at(-1).split(' ')
            total = stat.slice(11,15).reduce((s,x)=>s+Number(x),0)
            for (const tid of readdirSync(dir+'/task')) {
                let children
                try { children = readFileSync(dir+'/task/'+tid+'/children','utf8') }
                catch { continue }
                for (const id of children.trim().split(/\s+/)) if (id) total+=ticks(Number(id))
            }
        } catch (e) {if (e.code !== 'ENOENT') throw e}
        return total
    }
    return {sec:ticks(pid)/hz, processes:seen.size}
}
const html = `<!doctype html><style>*{margin:0}</style><canvas width=1280 height=800></canvas><script>
const ctx = document.querySelector("canvas").getContext("2d")
let frames=0, ticks=0, requests=0, changed=false
function draw() {
    ctx.fillStyle = changed ? "#00cc33" : "#cc3300"
    ctx.fillRect(0,0,1280,800)
    ctx.fillStyle="#004488"
    for(let i=0;i<100;i++)ctx.fillRect((i*71+frames*3)%1280,(i*53)%750+30,40,40)
    frames++
    requestAnimationFrame(draw)
}
draw()
setInterval(()=>{if(++ticks===60)changed=true;if(ticks%10===0)fetch('/ping').then(r=>r.text()).then(()=>requests++)},100)
</script>`
const server = createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'})
    res.end(req.url==='/' ? html : 'ok')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
function firstPixel(data) {
    const png = Buffer.from(data,'base64'), idats=[]
    for (let p=8; p<png.length;) {
        const size = png.readUInt32BE(p)
        if (png.toString('ascii',p+4,p+8)==='IDAT') idats.push(png.subarray(p+8,p+8+size))
        p+=size+12
    }
    // All PNG filters predict zero at the upper left.
    return inflateSync(Buffer.concat(idats)).subarray(1,4).toString('hex')
}
async function trial(mode,round) {
    const profile = mkdtempSync(here+'/profile-')
    const args = [...defaults,'--disable-extensions','--restore-last-session','--window-size=1280,800',
        '--force-device-scale-factor=2','--remote-debugging-port=0','--user-data-dir='+profile,
        ...(headed ? [] : ['--headless=new','--hide-scrollbars','--mute-audio']),
        ...(process.env.NO_SANDBOX==='1' ? ['--no-sandbox','--disable-setuid-sandbox'] : [])]
        .filter(f=>!mode.startsWith('occlusion') || !['--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'].includes(f))
    const child = spawn(chrome,args,{stdio:['ignore','ignore','pipe']})
    const exited = once(child,'exit')
    let log='', socket, sessionId, id=0
    child.stderr.on('data',chunk=>{log=(log+chunk).slice(-3000)})
    function kill(signal='SIGKILL') {
        if (child.exitCode!==null || child.signalCode || !child.pid) return
        try {
            const current=execFileSync('ps',['-o','pid,ppid,args','-p',String(child.pid)],{encoding:'utf8'})
            if (current.includes('--user-data-dir='+profile)) child.kill(signal)
        } catch {}
    }
    const stop = () => {kill('SIGTERM');process.exitCode=143}
    process.once('SIGTERM',stop)
    const deadline = setTimeout(kill,52000)
    const pending = new Map()
    function call(method,params={},session=sessionId) {
        return new Promise((resolve,reject)=>{
            const timer = setTimeout(()=>reject(Error('timeout: '+method)),method==='Page.navigate'?11000:7000)
            pending.set(++id,msg=>{clearTimeout(timer);msg.error?reject(Error(method+': '+msg.error.message)):resolve(msg.result)})
            socket.send(JSON.stringify({id,method,params,sessionId:session}))
        })
    }
    try {
        const portFile = profile+'/DevToolsActivePort'
        for(let i=0; !existsSync(portFile); i++) {
            if (child.exitCode!==null || child.signalCode || i>150) throw Error('launch failed '+log)
            await wait(50)
        }
        const [port,path]=readFileSync(portFile,'utf8').split('\n')
        socket = new WebSocket('ws://127.0.0.1:'+port+path)
        await once(socket,'open',{signal:AbortSignal.timeout(4000)})
        socket.onmessage=e=>{const msg=JSON.parse(e.data);pending.get(msg.id)?.(msg);pending.delete(msg.id)}
        const {product} = await call('Browser.getVersion')
        const {targetInfos} = await call('Target.getTargets')
        const {targetId} = await call('Target.createTarget',{url:'about:blank',newWindow:true})
        for(const tab of targetInfos) if(tab.type==='page') await call('Target.closeTarget',{targetId:tab.targetId})
        sessionId=(await call('Target.attachToTarget',{targetId,flatten:true})).sessionId
        const {windowId}=await call('Browser.getWindowForTarget')
        const bounds=windowState=>call('Browser.setWindowBounds',{windowId,bounds:{windowState}})
        const focus=enabled=>call('Emulation.setFocusEmulationEnabled',{enabled})
        const lifecycle=state=>call('Page.setWebLifecycleState',{state})
        const evaluate=async expression=>{
            const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
            if(r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description)
            return r.result.value
        }
        const stats=()=>evaluate('({frames,ticks,requests,changed,hidden:document.hidden})')
        await call('Page.enable')
        await call('Network.enable')
        await call('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false})
        if(mode==='focus-off-minimized') await focus(true)
        await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'})
        await wait(2000)
        let warm = await stats()
        for (let n=0; n<12 && (warm.frames<2 || warm.requests<1); n++) {
            await wait(250)
            warm=await stats()
        }
        if(warm.frames<2 || warm.requests<1) throw Error('did not warm up '+JSON.stringify(warm))
        await evaluate('changed=false; ticks=0')
        const minimized=['minimized','occlusion-minimized','focus-off-minimized','focused-minimized'].includes(mode)
        if(mode==='focus-off'||mode==='focus-off-minimized') await focus(false)
        if(mode==='focused-minimized') await focus(true)
        if(minimized) await bounds('minimized')
        await wait(500)
        const before=await stats()
        if(mode==='frozen') await lifecycle('frozen')
        const start=performance.now(), initial=cpu(child.pid)
        await wait(Math.max(0,20000-(performance.now()-start)))
        const final=cpu(child.pid), seconds=(performance.now()-start)/1000
        // A frozen page may not answer Runtime.evaluate until it is active.
        if(mode==='frozen') await lifecycle('active')
        const after=await stats()
        const windowState=(await call('Browser.getWindowBounds',{windowId})).bounds.windowState
        if(!after.changed) await evaluate('changed=true')
        const wake=performance.now()
        if(mode==='frozen') await call('Page.bringToFront')
        if(minimized) await bounds('normal')
        if(mode==='focus-off-minimized') await focus(true)
        const {frameTree} = await call('Page.getFrameTree')
        const {executionContextId} = await call('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'iii-paint'})
        const painted = await call('Runtime.evaluate',{contextId:executionContextId,expression:'new Promise(done => { requestAnimationFrame(() => requestAnimationFrame(() => done(true))); setTimeout(() => done(false), 3000) })',awaitPromise:true,returnByValue:true})
        if(painted.exceptionDetails) throw Error('no fresh paint')
        const readyMs=Math.round(performance.now()-wake)
        const pixel=firstPixel((await call('Page.captureScreenshot',{format:'png'})).data)
        const sec=+(final.sec-initial.sec).toFixed(2)
        const row={round,mode,product,headed,sandbox:!args.includes('--no-sandbox'),seconds:+seconds.toFixed(3),cpu:sec,
            corePercent:+(100*sec/seconds).toFixed(2),processes:[initial.processes,final.processes],windowState,
            hidden:after.hidden,changedDuringRest:after.changed,frames:after.frames-before.frames,ticks:after.ticks-before.ticks,
            requests:after.requests-before.requests,readyMs,painted:painted.result.value,pixel}
        console.log(JSON.stringify(row))
        appendFileSync(here+'/'+(headed?'headed':'headless')+'.jsonl',JSON.stringify(row)+'\n')
    } finally {
        sessionId=undefined
        if(socket?.readyState===1) await call('Browser.close').catch(()=>{})
        socket?.close()
        await Promise.race([exited,wait(2000,undefined,{ref:false})])
        if(child.exitCode===null && !child.signalCode) kill()
        process.off('SIGTERM',stop)
        clearTimeout(deadline)
        await exited
        rmSync(profile,{recursive:true,force:true,maxRetries:3})
    }
}
const began=performance.now()
const modes=process.argv.length>2 ? process.argv.slice(2) :
    ['drawing','minimized','focus-off','focus-off-minimized','frozen','occlusion','occlusion-minimized','focused-minimized']
try {
    for(let round=1;round<=Number(process.env.ROUNDS||5);round++)
        for(const mode of round%2 ? modes : [...modes].reverse()) {
            if(process.exitCode===143) break
            if(process.env.HEAVY_SHORT_ID && performance.now()-began>34000) throw Error('No time for a second trial')
            await trial(mode,round)
        }
} finally {server.close()}
