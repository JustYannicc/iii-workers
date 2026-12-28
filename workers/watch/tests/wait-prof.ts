// Where the plan's time goes for the largest pool, calm or with rushes: RUSHES=yes node --cpu-prof wait-prof.ts
const minute = 60_000, hour = 60 * minute, day = 24 * hour, start = Date.parse("2026-11-02T00:00:00Z");
const waits = (at: number, account: number) => { const past = at - start, now = (past % day) / hour; if (Math.floor(past / day) % 7 === 2 && account === 1 && now >= 13 && now < 16) return true; return ((now >= 10 && now < 10.5) || (now >= 15 && now < 15.5)) && (Math.floor(past / minute) * 7 + account * 5) % 9 < 3; };
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, n) => s === "vitest" ? { url: "data:text/javascript,export const vi={};export const afterAll=()=>{};export const beforeAll=afterAll,afterEach=afterAll,beforeEach=afterAll,onTestFinished=afterAll;export const test=()=>{}", shortCircuit: true } : n(s, c) });
const { gaugeView } = await import("../src/gauge-projection.ts");
const { planReadings } = await import("../src/plan-readings.ts");
const { prepareCapacity } = await import("../src/prepare-capacity.ts");
const { projectCapacity } = await import("../src/projection.ts");
const { settleBalances } = await import("../src/settled-balances.ts");
const { packCapture } = await import("../src/capture-layout.ts");
const { openCapture, patternOf } = await import("../src/capture-format.ts");
const { ranks } = await import("../src/reading-order.ts");
const { bookedPool } = await import("./booked-pools.ts");
const { evidenceFor } = await import("./session-pools.ts");
const base = { ages: [26_000, 71_000], booked: 30, busy: 0.5, models: 3, real: 20, running: 1, weeks: 4, ...(process.env.RUSHES === "yes" && { waits }) } as const;
const cl = bookedPool({ ...base, accounts: 13, provider: "claude" }), co = bookedPool({ ...base, accounts: 8, joined: false, provider: "codex", seed: 1 } as any), cache = new Map();
const rows = cl.map((r, i) => { const routes = [...r.routes, ...co[i]!.routes]; return openCapture(packCapture({ at: r.at, regular: true, routes } as any), ranks(routes as any), cache); });
const time = <T>(name: string, run: () => T) => { const from = process.cpuUsage(), out = run(), c = process.cpuUsage(from); console.log(`TIME ${name.padEnd(12)} ${((c.user + c.system) / 1e6).toFixed(2)} s`); return out; };
const e = evidenceFor(rows, 20, "claude", "slot-0"), all = { ...e, policy: { ...e.policy, prices: e.policy.prices.flatMap((p) => [p, { ...p, provider: "codex" }]) } };
const marked: any = planReadings(rows).rows, kinds = new Set(marked.map((r: any) => patternOf(r))); console.log(`TIME ${kinds.size} layouts, ${new Set(rows.map((r: any) => patternOf(r))).size} stored, ${marked.filter((r: any) => r.routes.some((x: any) => x.waits)).length} marked`);
const count = (plan: any) => { let n = 0, ms = 0; const verify = plan.verify; return { ...plan, verify: (t: any) => { const from = performance.now(); const out = verify(t); ms += performance.now() - from; n += 1; return out; }, say: () => console.log(`TIME   ${n} trials, ${Math.round(ms)} ms`) }; };
for (const round of [1, 2]) {
  console.log(`TIME round ${round}, ${rows.length} minutes`);
  const read = time("readings", () => planReadings(rows)); time("settle", () => settleBalances(read.rows));
  const p = count(time("prepare", () => prepareCapacity(all, [], false, true))); time("forecast", () => projectCapacity(p.request, p.verify, "exhausted")); p.say();
  const g = count(time("prepare dial", () => prepareCapacity(all, [], true))); time("dial", () => gaugeView(g)); g.say();
}
