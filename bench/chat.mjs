// node chat.mjs <label> : what one opened chat costs iii-directory, on a running stack.
import { execSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { chromium } from "playwright";
import { registerWorker } from "iii-sdk";
const label = process.argv[2], url = "ws://127.0.0.1:49711", page_url = "http://127.0.0.1:49712/", LOG = "directory.log";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sh = (command) => { try { return execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const linux = process.platform === "linux";
/** CPU seconds of a process so far. */
const cpu = (pid) => {
  if (!linux) return sh(`ps -o cputime= -p ${pid}`).split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
  return (Number(f[11]) + Number(f[12])) / 100;
};
const directory = readFileSync("directory.pid", "utf8").trim();
const enginePid = linux ? sh("ss -Hltnp 'sport = :49711'").match(/pid=(\d+)/)?.[1] : sh("lsof -nP -tiTCP:49711 -sTCP:LISTEN").split("\n")[0];
if (!directory || !enginePid) throw new Error(`no process: directory ${directory}, engine ${enginePid}`);

/** What iii-directory asked the engine for so far: proxy.mjs counts it. */
const counted = async () => (await fetch("http://127.0.0.1:49722/")).json();

const words = "reads the orders of a garden shop and says which trees are still missing from the delivery ";
const schema = (i) => ({ type: "object", properties: Object.fromEntries([...Array(6).keys()].map((k) => [`field_${k}`, { type: "string", description: words + i }])) });
const load = [...Array(110).keys()].map((w) => registerWorker(url, { workerName: `garden-${w}` }));
for (let i = 0; i < 1900; i++) load[i % 110].registerFunction(`garden-${i % 60}::trees::action-${i}`, async () => ({}), { description: `Number ${i}: ${words}`, request_format: schema(i), response_format: schema(i) });

const me = registerWorker(url, { workerName: "measure" });
/** Until iii-directory has been idle for `ms`: every index is built. */
const idle = async (ms, most) => { const end = Date.now() + most; let last = cpu(directory), since = Date.now(); while (Date.now() - since < ms && Date.now() < end) { await sleep(250); const now = cpu(directory); if (now - last > 0.02) since = Date.now(); last = now; } return Date.now() < end; };
await sleep(8000);
if (!(await counted())["functions::list"]) throw new Error("iii-directory does not go through the proxy");
console.log(label, "idle after the start:", await idle(5000, 150000), "cpu so far", cpu(directory));

const log = (from) => readFileSync(LOG, "utf8").slice(from).replace(/\x1b\[[0-9;]*m/g, "");
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const open = async (watch, during) => {
  await idle(2500, 40000);
  const from = statSync(LOG).size, [d, e, t] = [cpu(directory), cpu(enginePid), Date.now()];
  const before = await counted();
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
  await page.routeWebSocket((u) => u.pathname.endsWith("/ws"), (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => ws.send(m));
    ws.onMessage((m) => {
      let call = {}; try { call = JSON.parse(String(m)); } catch {}
      const answer = (result) => ws.send(JSON.stringify({ type: "invocationresult", invocation_id: call.invocation_id, function_id: call.function_id, result }));
      if (call.function_id === "ade::workspace::get") return answer({ value: { tabs: [{ id: "one", columns: 1, screens: ["chat:cost-chat"] }], activeTabId: "one" } });
      if (call.function_id === "ade::workspace::set") return answer({});
      server.send(m);
    });
  });
  await page.goto(page_url, { timeout: 60000 });
  const extra = await during?.();
  await sleep(Math.max(0, watch - (Date.now() - t)));
  const lines = log(from);
  const calls = Object.fromEntries(Object.entries(await counted()).map(([name, now]) => [name, +(now - (before[name] ?? 0)).toFixed(1)]).filter(([, n]) => n));
  const result = { ...calls, directory_cpu_s: +(cpu(directory) - d).toFixed(2), engine_cpu_s: +(cpu(enginePid) - e).toFixed(2),
    catalog_changed: [...lines.matchAll(/discovery catalog refreshed functions=(\d+)/g)].map((m) => Number(m[1])),
    failed_batches: (lines.match(/info batch failed|catalog incomplete/g) ?? []).length, ...extra };
  await page.close();
  return result;
};
for (let n = 1; n <= 5; n++) console.log(label, `chat ${n}`, JSON.stringify(await open(12000)));
// A function registered while a page opens must be found.
for (const [n, word] of ["walrus", "ocelot", "narwhal"].entries()) {
  const during = async () => {
    await sleep(300 * (n + 1));
    const at = Date.now();
    me.registerFunction(`measure::${word}`, async () => ({}), { description: `Feeds the ${word}.` });
    const found = async () => { const a = await me.call({ function_id: "directory::search_functions", payload: { capabilities: [`feed the ${word}`] } }).catch(() => ({})); return (a.workers ?? []).some((w) => w.functions.some((f) => f.function_id === `measure::${word}`)); };
    while (!(await found()) && Date.now() - at < 25000) await sleep(100);
    return { found_after_s: +((Date.now() - at) / 1000).toFixed(1) };
  };
  console.log(label, `chat with a new function ${n + 1}`, JSON.stringify(await open(12000, during)));
}
await browser.close();
process.exit(0);
