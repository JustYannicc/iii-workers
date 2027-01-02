// Loaded via stdin in workers/web-sessions. Use the real Browser and Pace layers.
import "iii-effect/private";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {Effect, Layer, Option} from "effect";
import {layer} from "iii-effect";
import {IIIWorker} from "../../packages/iii-effect/src/service.ts";
import {leave,probe} from "./src/page-scripts.ts";
import {Browser, STEP_MS} from "./src/browser.ts";
import {stockBrowser} from "./src/browser-stock.ts";
import {pace, Pace} from "./src/pace.ts";
import {empty} from "./src/saved.ts";
import {runSteps} from "./src/steps.ts";
import {openFragment} from "./src/fragment.ts";

assert.equal(process.env.III_URL, process.env.III_ENGINE_WS_URL);
assert.match(process.env.III_URL, /^ws:\/\/127\.0\.0\.1:(?!49134$|3113$|9$)\d+$/u);
let appLoads = 0, redirects = 0, prompted = false, phase="a";
const blankView=probe({},"view");
const report=(event,value)=>console.log(event,JSON.stringify(value));
let sawBlank=false;
// Observe the actual worker response before call() narrows it to the adapter's schema.
const observe=Layer.effect(IIIWorker,Effect.gen(function*(){
  const real=yield* IIIWorker;
  return {...real,invoke(request){
    const code=request.payload?.code;
    const label=code===leave?"c leave":code===blankView?"d blank view":undefined;
    const invoked=real.invoke(request);
    if(!label || request.functionId!=="browser::execute") return invoked;
    return invoked.pipe(
      Effect.tap(raw=>Effect.sync(()=>{
        report(phase+" "+label+" raw",raw);
        if(code===blankView && raw?.result?.address==="about:blank") sawBlank=true;
      })),
      Effect.tapError(error=>Effect.sync(()=>report(phase+" "+label+" error",error)))
    );
  }};
}));
const server = createServer((req,res)=>{
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Content-Type","text/html; charset=utf-8");
  switch(req.url) {
    case "/sign-in":
      res.setHeader("Set-Cookie","member=yes; HttpOnly; Path=/; SameSite=Lax");
      res.end('<script>sessionStorage.setItem("member","yes")</script>Signed in');
      return;
    case "/":
      redirects++;
      res.writeHead(302,{Location:"/org/app"});
      res.end();
      return;
    case "/prompt":
      prompted=true;
      res.writeHead(204);res.end();return;
    case "/org/app":
      appLoads++;
      report(phase+" app request",{method:req.method,cookie:req.headers.cookie??null});

      res.end(`<body><button id="arm">Edit</button><main></main><script>
        const inTab=sessionStorage.getItem("member");
        const fromCookie=${JSON.stringify(req.headers.cookie?.includes("member=yes")??false)};
        document.body.dataset.fromCookie=String(fromCookie);
        document.body.dataset.inTab=String(inTab);
        if (fromCookie && inTab==="yes") {
          document.body.classList.add("member");
          const main=document.querySelector("main");
          if (!location.hash) main.textContent="Old view";
          if (location.hash==="#home/dashboard") setTimeout(()=>{
            main.textContent="Fresh view";
            main.id="ready";
          },750);
        }
        document.querySelector("button").onclick=()=>{
          if (!navigator.userActivation.hasBeenActive) return;
          addEventListener("beforeunload",event=>{
            navigator.sendBeacon("/prompt","asked");
            event.preventDefault(); event.returnValue=true;
          });
          document.querySelector("button").textContent="Armed";
        };
      </script></body>`);
      return;
    default:res.writeHead(404);res.end();
  }
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
try {
  const {port}=server.address();
  assert.ok(![3113,49134].includes(port));
  const origin="http://127.0.0.1:"+port;
  const site={id:"sample",name:"Sample",origins:[origin],pages:["/","/org/app"],
    fragments:["home/dashboard"],endpoints:[],signed_in:{css:".member",path:"/"}};
  const account="sample";
  const program=Effect.gen(function* trial(){
    const tab=yield* (yield* Browser).open({visible:false,ttlMs:120000});
    yield* tab.go(origin+"/sign-in","document");
    const page=yield* Effect.result(runSteps(tab,site,account,[
      {do:"fragment",fragment:"home/dashboard"},
      {do:"wait",target:{css:"#ready"},timeout_ms: 5000},
      {do:"read",as:"view",fields:{title:{css:"main"}}}
    ],{gapMs: 1000, mostWaitMs: 5000},empty));
    report("a run",page._tag==="Success"?page.success:page.failure);
    // If leave itself failed, the production step never got to probe the blank document.
    if(!sawBlank){
      const after=yield* Effect.result(tab.view({}));
      report("d independent view",after._tag==="Success"?after.success:after.failure);
    }
    const state=yield* Effect.result(tab.read(undefined,{
      cookie:{css:"body",attr:"data-from-cookie"},
      sessionStorage:{css:"body",attr:"data-in-tab"}
    }));
    report("a app indicators",state._tag==="Success"?state.success:state.failure);
    const passed=page._tag==="Success" && page.success.results.view.title==="Fresh view" &&
      redirects===1 && appLoads===2 && sawBlank && state._tag==="Success" &&
      state.success.cookie==="true" && state.success.sessionStorage==="yes";
    if(!passed) process.exitCode=1;
    phase="b";
    if(!passed) yield* tab.go(origin+"/org/app","document");
    // A real input event gives Chromium the user activation required to show a question.
    const target=yield* tab.locate({css:"#arm"},false);
    assert.ok(Option.isSome(target) && !target.value.blocked);
    yield* tab.click(target.value);
    assert.equal((yield* tab.read(undefined,{armed:{css:"#arm"}})).armed,"Armed");
    const turn=yield* Pace;
    const started=performance.now();
    const result=yield* Effect.result(openFragment({
      tab,site,account,visitor:false,take:turn.turn(site.id,account,1000,5000)
    },"home/dashboard").pipe(Effect.timeout(STEP_MS+7000)));
    const elapsed=Math.round(performance.now()-started);
    report("b beforeunload", {prompted,elapsed,result:result._tag==="Failure"?result.failure:"navigated"});
    assert.ok(prompted,"the beforeunload handler never reported the question");
    assert.ok(result._tag==="Failure" && result.failure._tag==="BrowserFailed",
      "expected the fragment step to report a blocked navigation within its own deadline");
    console.log("PASS bounded failure",result.failure.reason);
  });
  const worker=layer({name:"web-sessions",description:"Local fragment trial",version:"0.0.1",telemetry:false});
  await Effect.runPromise(program.pipe(Effect.scoped,Effect.provide(
    Layer.merge(stockBrowser,pace).pipe(Layer.provide(observe.pipe(Layer.provide(worker))))
  )));
} finally {
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
