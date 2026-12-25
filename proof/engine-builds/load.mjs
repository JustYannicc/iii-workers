// node load.mjs ENGINE_PID LABEL — the same load on whichever build of the engine runs on 49134:
// many workers and functions, observers that take the whole function list, then stored traces read back.
import { readFileSync, readdirSync } from "node:fs";
import { registerWorker } from "iii-sdk";

const [pid, label] = process.argv.slice(2);
const url = "ws://127.0.0.1:49777";
const CALLS = Number(process.env.CALLS ?? 30_000);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const read = (path) => { try { return readFileSync(path, "utf-8"); } catch { return ""; } };
const now = () => {
  const stat = (read(`/proc/${pid}/stat`).split(") ")[1] ?? "").split(" ");
  if (stat.length < 20) return { at: Date.now(), memory: {}, faults: 0, program: 0, kernel: 0, switches: 0 }; // not Linux: a dry run
  let switches = 0;
  for (const task of readdirSync(`/proc/${pid}/task`)) {
    for (const [, count] of read(`/proc/${pid}/task/${task}/status`).matchAll(/ctxt_switches:\s+(\d+)/gu)) switches += Number(count);
  }
  const memory = Object.fromEntries([...read(`/proc/${pid}/status`).matchAll(/^(VmRSS|VmHWM):\s+(\d+)/gmu)].map(([, k, v]) => [k, Math.round(Number(v) / 1024)]));
  return { at: Date.now(), memory, faults: Number(stat[7]), program: stat[11] / 100, kernel: stat[12] / 100, switches };
};
const quiet = async () => { // the engine used under 5% of a core for two seconds
  for (let left = 60; left > 0; left -= 1) { const a = now(); await wait(2000); const b = now(); if (b.program + b.kernel - a.program - a.kernel < 0.2) return; }
};
const measure = async (what, run) => {
  await quiet(); const a = now(); const said = await run(); const done = Date.now(); await quiet(); const b = now();
  console.log(JSON.stringify({ label, what, program: +(b.program - a.program).toFixed(1), kernel: +(b.kernel - a.kernel).toFixed(1), switches: b.switches - a.switches, faults: b.faults - a.faults, answered_ms: done - a.at, rss_mb: b.memory.VmRSS, peak_mb: b.memory.VmHWM, ...said }));
};

const WORKERS = 110; const FUNCTIONS = 1900; const clients = [];
const words = "reads the orders of a garden shop and says which trees are still missing from the delivery that left the nursery this week ";
const schema = { type: "object", properties: Object.fromEntries(["shop", "tree", "week", "note"].map((k) => [k, { type: "string", description: words }])) };
for (let w = 0; w < WORKERS; w += 1) {
  const client = registerWorker(url, { workerName: `garden-${w}` }); clients.push(client);
  for (let i = w; i < FUNCTIONS; i += WORKERS) client.registerFunction(`garden-${w}::action-${i}`, async () => ({ ok: true }), { description: `${i}: ${words.repeat(3)}`, metadata: { note: words }, request_format: schema, response_format: schema });
}
let heard = 0;
for (let i = 0; i < 8; i += 1) {
  clients[i].registerFunction(`garden-${i}::on-change`, async () => { heard += 1; return null; });
  await clients[i].observe({ function_id: "engine::on-functions-changed", capture: ["output"] }, `garden-${i}::on-change`).ready();
}
const list = (client) => client.trigger({ function_id: "engine::functions::list", payload: { include_internal: true }, timeoutMs: 60_000 });
await wait(5000); const listed = await list(clients[0]);
console.log(JSON.stringify({ label, functions: listed.functions.length, list_mb: +(JSON.stringify(listed).length / 1e6).toFixed(2) }));

const openPages = async () => {
  heard = 0;
  await Promise.all([0, 1, 2].map(async (n) => {
    const page = registerWorker(url, { workerName: `page-${n}` });
    // In waves, as a page registers what it needs while its parts load: each wave is a change of its own.
    for (let wave = 0; wave < 5; wave += 1) {
      for (let i = 0; i < 8; i += 1) page.registerFunction(`page-${n}::handler-${wave}-${i}`, async () => null, { metadata: { internal: true } });
      await Promise.all([wait(300), ...Array.from({ length: 4 }, () => list(page))]);
    }
    await page.shutdown();
  }));
  return { heard };
};
if (process.env.SOAK) { // the same pages again and again: does memory level off, and does it come back?
  const memory = []; const start = now();
  for (let round = 1; round <= Number(process.env.SOAK); round += 1) { await openPages(); if (round % 10 === 0) memory.push(now().memory.VmRSS); }
  const busy = now(); await wait(130_000); const rest = now().memory;
  console.log(JSON.stringify({ label, soak: Number(process.env.SOAK), cpu: +(busy.program + busy.kernel - start.program - start.kernel).toFixed(1), rss_every_10_mb: memory, rss_after_two_minutes_mb: rest.VmRSS, peak_mb: rest.VmHWM }));
  process.exit(0);
}
await measure("pages open: 3 pages, 5 waves of 8 functions and 4 lists each", openPages);
await measure("many small calls", async () => {
  let next = 0;
  await Promise.all(Array.from({ length: 200 }, async () => { while (next < CALLS) { const i = next % FUNCTIONS; next += 1; await clients[(i + 7) % WORKERS].trigger({ function_id: `garden-${i % WORKERS}::action-${i}`, payload: { shop: "a" }, timeoutMs: 60_000 }); } }));
});
await wait(15_000); // the workers hand their traces over in batches
await measure("four trace lists at once", async () => {
  const ask = (payload) => clients[0].trigger({ function_id: "engine::traces::list", payload: { include_internal: false, limit: 100, sort_by: "start_time", sort_order: "desc", ...payload }, timeoutMs: 120_000 });
  const answers = await Promise.all([ask({}), ask({ start_time: Date.now() - 600_000 }), ask({}), ask({ start_time: Date.now() - 600_000 })]);
  return { totals: answers.map((a) => a.total) };
});
process.exit(0);
