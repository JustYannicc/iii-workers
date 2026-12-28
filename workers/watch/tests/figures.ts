// The figures and marks of ten histories, one line each, to compare two versions of the source.
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
registerHooks({ resolve: (s, c, n) => s === "vitest" ? { url: "data:text/javascript,export const vi={};export const afterAll=()=>{};export const beforeAll=afterAll,afterEach=afterAll,beforeEach=afterAll,onTestFinished=afterAll;export const test=()=>{}", shortCircuit: true } : n(s, c) });
const { planReadings } = await import("../src/plan-readings.ts"), { recapture } = await import("../src/capture-format.ts"), { prepareCapacity } = await import("../src/prepare-capacity.ts"), { projectCapacity } = await import("../src/projection.ts"), { gaugeView } = await import("../src/gauge-projection.ts"), { bookedPool } = await import("./booked-pools.ts"), { evidenceFor } = await import("./session-pools.ts"), { start } = await import("./claude-data.ts");
const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const rush = (at: number, a: number) => { const now = ((at - start) % day) / hour; return ((now >= 10 && now < 10.5) || (now >= 15 && now < 15.5)) && (Math.floor((at - start) / minute) * 7 + a * 5) % 9 < 3; };
const cases = { "always on one": (_at: number, a: number) => a === 1, "every other minute": (at: number, a: number) => a < 3 && Math.floor((at - start) / minute) % 2 === 0, never: () => false, rush, "sometimes for hours": (at: number, a: number) => (Math.floor((at - start) / (3 * hour)) * 13 + a * 7) % 40 === 0 };
for (const [name, waits] of Object.entries(cases)) for (const refuses of [false, true]) {
  const cache = new Map(); let rows: any = bookedPool({ accounts: 8, booked: 30, busy: 0.5, models: 3, provider: "claude", real: 20, running: 1, waits, weeks: 3 } as any);
  if (refuses) rows = rows.map((row: any) => recapture(row, row.routes.map((r: any) => (r.model === "claude-sonnet-5-6" ? { ...r, healthy: false } : r)).map(({ unavailable, ...r }: any) => (unavailable ? { ...r, unavailable } : r)), cache));
  const hash = createHash("sha256"); let empty = 0, marked = 0;
  for (const row of planReadings(rows).rows) { for (const r of row.routes as any[]) { if (r.windows.some((w: any) => w.remaining - w.reserved < 100)) empty += 1; if (r.healthy) { hash.update(`${row.at} ${r.account} ${r.model} ${r.waits === true}|`); marked += Number(r.waits === true); } } }
  const e = evidenceFor(rows, 10, "claude", "slot-0"), p = prepareCapacity(e, [], false, true), x: any = projectCapacity(p.request, p.verify, "exhausted").stages[0]!.providers[0], g: any = gaugeView(prepareCapacity(e, [], true)).providers[0];
  console.log(`FIG ${name}, a model refused ${refuses} | required ${x.required} ${x.reason ?? "fine"} | dial ${g.sparePercent} ${g.state} additional ${g.additional} at ${g.bindingAt} | ${marked} routes marked, ${empty} with an empty limit | ${hash.digest("hex").slice(0, 16)}`);
}
