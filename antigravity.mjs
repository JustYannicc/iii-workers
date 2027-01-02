// A local model, a fresh profile, and ACP only. No tool is requested.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import assert from "node:assert/strict";

const root = await mkdtemp(join(process.env.RUNNER_TEMP, "local-model-"));
const home = join(root, ".gemini");
const profile = join(home, "antigravity-cli");
const cwd = join(root, "chat");
await mkdir(profile, { recursive: true });
await mkdir(cwd);
const word = "local-test-only";
const model = "told-local-model";
let turns = 0;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const action = path.split(":").at(-1);
  const allowed = ["streamGenerateContent", "generateContent", "countTokens"];
  if (req.method !== "POST" || !allowed.includes(action)
    || path !== "/v1beta/models/" + model + ":" + action
    || req.headers["x-goog-api-key"] !== word) {
    console.log("Unexpected route or header", { method: req.method, version: path.startsWith("/v1beta/"), action: allowed.includes(action), header: req.headers["x-goog-api-key"] === word });
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const part of req) body += part;
  if (action === "countTokens") {
    res.writeHead(200, {"content-type":"application/json"}).end('{"totalTokens":10}');
    return;
  }
  if (body.includes("local trial")) turns++;
  const data = JSON.stringify({
    candidates: [{content: {role:"model",parts:[{text:"Local model answered."}]}, index:0, finishReason:"STOP"}],
    modelVersion:model, usageMetadata:{promptTokenCount:10,candidatesTokenCount:4,totalTokenCount:14},
  });
  const stream = action === "streamGenerateContent";
  res.writeHead(200, {"content-type":stream?"text/event-stream":"application/json"});
  res.end(stream ? "data: " + data + "\n\n" : data);
});
server.listen(0, "127.0.0.1");
await once(server,"listening");
const base = "http://127.0.0.1:" + server.address().port;
const modelName = "gemini-api://" + base + "/models/" + model;
await writeFile(join(profile,"settings.json"),JSON.stringify({
  auth:{type:"gemini-api-key"}, modelProvider:"gemini",
  customModelsConfig:{customModels:[{modelName,label:"Local trial"}]},
}));
const child = spawn(process.argv[2], ["acp","--gemini-dir",home,"--app-data-dir","antigravity-cli"], {
  cwd,
  env:{
    PATH:process.env.PATH, HOME:root, TMPDIR:root, GEMINI_HOME:home,
    GEMINI_API_KEY:word, GOOGLE_GEMINI_BASE_URL:base, AGY_CLI_DISABLE_AUTO_UPDATE:"true",
    DO_NOT_TRACK:"1", AGY_ACP_FORCE_FILE_STORAGE:"1", BROWSER:"false",
    HTTPS_PROXY:"http://127.0.0.1:9", HTTP_PROXY:"http://127.0.0.1:9", NO_PROXY:"127.0.0.1,localhost",
    III_URL:"ws://127.0.0.1:9", III_ENGINE_WS_URL:"ws://127.0.0.1:9", III_ENGINE_URL:"ws://127.0.0.1:9",
  },
  stdio:["pipe","pipe","ignore"],
});
const pending = new Map();
let id = 0;
let answer = "";
let usage;
function send(message) {child.stdin.write(JSON.stringify({jsonrpc:"2.0",...message}) + "\n");}
function call(method,params) {
  const n = ++id;
  return new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>reject(new Error(method+" timed out")),45000);
    pending.set(n, rpc=>{
      clearTimeout(timer);
      if (rpc.error) reject(new Error(method+" error "+rpc.error.code));
      else resolve(rpc.result);
    });
    send({id:n,method,params});
  });
}
createInterface({input:child.stdout}).on("line",line=>{
  let rpc;
  try {rpc=JSON.parse(line);} catch {return;}
  if (!rpc.method && pending.has(rpc.id)) {
    pending.get(rpc.id)(rpc);
    pending.delete(rpc.id);
  } else if (rpc.method && rpc.id != null) {
    if (rpc.method==="session/request_permission") send({id:rpc.id,result:{outcome:{outcome:"cancelled"}}});
    else send({id:rpc.id,error:{code:-32601,message:"Not supported"}});
  } else if (rpc.method==="session/update") {
    const update=rpc.params.update;
    if (update.sessionUpdate==="agent_message_chunk") answer+=update.content?.text??"";
    if (update.sessionUpdate==="usage_update") usage=update.size;
  }
});
child.on("exit",()=>{for (const cb of pending.values()) cb({error:{code:"exit"}});pending.clear();});
try {
  const init=await call("initialize",{protocolVersion:1,clientCapabilities:{},clientInfo:{name:"acp-client",version:"1"}});
  const keyMethod=init.authMethods?.some(m=>m.id==="gemini-api-key");
  console.log("API key method",Boolean(keyMethod));
  if (keyMethod) await call("authenticate",{methodId:"gemini-api-key"});
  const session=await call("session/new",{cwd,mcpServers:[]});
  const option=session.configOptions?.find(o=>o.category==="model");
  const ids = [...(session.models?.availableModels??[]).map(m=>m.modelId),
    ...(option?.options??[]).flatMap(m=>m.options??[m]).map(m=>m.value)];
  const choice=ids.find(m=>typeof m==="string" && m.includes(model));
  console.log("Advertised", {count:ids.length,custom:Boolean(choice),exact:choice===modelName});
  assert.ok(choice,"The local custom model must be selectable");
  const sessionId=session.sessionId;
  if (option) await call("session/set_config_option",{sessionId,configId:option.id,value:choice});
  else await call("session/set_model",{sessionId,modelId:choice});
  await call("session/prompt",{sessionId,prompt:[{type:"text",text:"local trial"}]});
  console.log("Local requests",turns,"window",typeof usage==="number"?usage:"unknown");
  assert.ok(turns>0 && answer.includes("Local model answered."));
} finally {
  child.stdin.end();
  server.closeAllConnections();
  server.close();
}
