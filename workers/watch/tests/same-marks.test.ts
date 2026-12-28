// Whether the marks are the same as before the change, minute by minute, and how long both take.
import { markWaiting as before } from "./waiting-before.ts";
import { markWaiting as now } from "../src/waiting-accounts.ts";
import { recapture } from "../src/capture-format.ts";
import { bookedPool } from "./booked-pools.ts";
import { start } from "./claude-data.ts";
import { test } from "vitest";
import assert from "node:assert/strict";
const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const rush = (at: number, a: number) => { const now = ((at - start) % day) / hour; return ((now >= 10 && now < 10.5) || (now >= 15 && now < 15.5)) && (Math.floor((at - start) / minute) * 7 + a * 5) % 9 < 3; };
const cases = { "always on one": (_at: number, a: number) => a === 1, "every other minute": (at: number, a: number) => a < 3 && Math.floor((at - start) / minute) % 2 === 0, never: () => false, rush, "sometimes for hours": (at: number, a: number) => (Math.floor((at - start) / (3 * hour)) * 13 + a * 7) % 40 === 0 };
test("the marks are the same as before", () => {
let bad = 0;
for (const [name, waits] of Object.entries(cases)) for (const refuses of [false, true]) {
  const cache = new Map();
  let rows: any = bookedPool({ accounts: 14, booked: 30, busy: 0.5, models: 3, provider: "claude", real: 20, running: 1, waits, weeks: 5 } as any);
  // One model is out everywhere, and one account is not read now and then.
  if (refuses) rows = rows.map((row: any, i: number) => recapture(row, row.routes.map((r: any) => (r.account === "slot-2" && i % 97 < 3 ? { ...r, connected: false, healthy: false, windows: [], unavailable: undefined } : r.model === "claude-sonnet-5-6" && i % 5000 < 4000 ? { ...r, healthy: false } : r)).map(({ unavailable, ...r }: any) => (unavailable ? { ...r, unavailable } : r)), cache));
  const time = (f: any) => { const from = performance.now(), out = f(["claude", "codex"], rows); return { ms: Math.round(performance.now() - from), out }; };
  time(now); const a = time(before), b = time(now), c = time(before), d = time(now);
  let differ = 0, marked = 0;
  for (const [i, row] of b.out.entries()) { const [x, y] = [a.out[i], row].map((r: any) => r.routes.map((q: any) => `${q.account} ${q.model} ${q.healthy} ${q.waits === true} ${q.windows.length}`).join("|")); differ += Number(x !== y); marked += Number(y.includes(" true ") && row !== rows[i]); }
  bad += differ; console.log(`SAME ${name}, a model refused ${refuses} | ${rows.length} minutes, ${marked} marked, ${differ} differ | before ${Math.min(a.ms, c.ms)} ms, now ${Math.min(b.ms, d.ms)} ms`);
}
console.log(`END ${bad} differ`); assert.equal(bad, 0);
}, 600_000);
