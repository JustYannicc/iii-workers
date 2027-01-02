// A local model, a fresh profile, and ACP only. No tool is requested.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

const [, , binary, address, location, trial] = process.argv;
const builtin = trial === "builtin";
const atStart = trial === "model" || trial === "bare-model";
// Log model names only. Never print URLs, messages or agent error bodies.
function name(id) {
  const last = id?.split("/").at(-1);
  return last && /^[a-z0-9._-]{1,120}$/i.test(last) ? last : undefined;
}

const root = await mkdtemp(join(process.env.RUNNER_TEMP, "local-model-"));
const home = join(root, ".gemini");
const profile = join(home, "antigravity-cli");
const cwd = join(root, "chat");
await mkdir(profile, { recursive: true });
await mkdir(cwd);
const word = "local-test-only";
const model = "told-local-model";
const reached = new Set();
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const route = url.pathname.match(/^\/v1(?:beta)?\/models\/([\w.-]+):(streamGenerateContent|generateContent|countTokens)$/);
  if (req.method !== "POST" || !route) {
    res.writeHead(404).end();
    return;
  }
  const [, actual, action] = route;
  const correct = req.headers["x-goog-api-key"] === word || url.searchParams.get("key") === word;
  if (!correct) {
    console.log("Model reached local server without expected test key", name(actual));
    res.writeHead(403).end();
    return;
  }
  let body = "";
  for await (const part of req) body += part;
  if (action === "countTokens") {
    res.writeHead(200, {"content-type":"application/json"}).end('{"totalTokens":10}');
    return;
  }
  if (body.includes("local trial")) {
    reached.add(actual);
    console.log("Prompt reached local server", name(actual));
  }
  const data = JSON.stringify({
    candidates: [{content: {role:"model",parts:[{text:"Local model answered."}]}, index:0, finishReason:"STOP"}],
    modelVersion:actual, usageMetadata:{promptTokenCount:10,candidatesTokenCount:4,totalTokenCount:14},
  });
  const stream = action === "streamGenerateContent";
  res.writeHead(200, {"content-type":stream?"text/event-stream":"application/json"});
  res.end(stream ? "data: " + data + "\n\n" : data);
});
server.listen(0, "127.0.0.1");
await once(server,"listening");
const base = "http://127.0.0.1:" + server.address().port;
const host = address === "http" ? base : new URL(base).host;
const modelName = "gemini-api://" + host + "/models/" + model;
await writeFile(join(profile,"settings.json"),JSON.stringify({
  auth:{type:"gemini-api-key"}, modelProvider:"gemini",
  customModelsConfig:{customModels:[{modelName,label:"Local trial"}]},
}));
const args = ["acp"];
if (location === "explicit") args.push("--gemini-dir", home, "--app-data-dir", "antigravity-cli");
if (atStart) args.push("--model", trial === "model" ? modelName : model);
const child = spawn(binary, args, {
  cwd,
  env:{
    PATH:process.env.PATH, HOME:root, TMPDIR:root,
    ...(location === "explicit" ? {GEMINI_HOME:home} : {}),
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
    const timer = setTimeout(() => {
      pending.delete(n);
      reject(new Error(method + " timed out"));
    }, 20000);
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
  if (trial !== "automatic") {
    if (!keyMethod) throw new Error("Missing API key method");
    await call("authenticate", {methodId:"gemini-api-key"});
  }
  const session=await call("session/new",{cwd,mcpServers:[]});
  const option = session.configOptions?.find(o => o.category === "model" || o.id === "model");
  const values = (option?.options ?? []).flatMap(o => o.options ?? [o]).map(o => o.value);
  const legacy = (session.models?.availableModels ?? []).map(m => m.modelId);
  const ids = [...new Set([...values, ...legacy])].filter(id => typeof id === "string");
  const custom = ids.find(id => id.includes(model));
  const own = ids.filter(id => id !== custom && name(id));
  const firstGemini = own.find(id => /^gemini[-_.][0-9]/i.test(name(id)))
    ?? own.find(id => /gemini/i.test(name(id))) ?? own[0];
  const choice = builtin ? firstGemini : custom;
  console.log("Advertised", {count: ids.length, custom: Boolean(custom), exact: custom === modelName});
  if (builtin) console.log("Built-in names", own.map(name));
  if (atStart || choice) {
    const {sessionId} = session;
    if (!atStart) {
      if (values.includes(choice)) {
        await call("session/set_config_option", {sessionId, configId:option.id, value:choice});
      } else {
        await call("session/set_model", {sessionId, modelId:choice});
      }
    }
    const expected = builtin ? name(choice) : model;
    console.log("Selected", expected);
    await call("session/prompt", {sessionId, prompt:[{type:"text",text:"local trial"}]});
    const matched = reached.has(expected);
    const answered = answer.includes("Local model answered.");
    console.log("Result", {matched, answered, window: typeof usage === "number" ? usage : "unknown"});
    if (!matched || !answered) process.exitCode = 2;
  } else {
    console.log("No selectable model for this trial");
    process.exitCode = 2;
  }
} finally {
  console.log("Local generation names", [...reached].map(name));
  child.stdin.end();
  server.closeAllConnections();
  server.close();
}
