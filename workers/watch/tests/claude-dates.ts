// One made-up Claude pool of four accounts, two weeks. Every answer dates the same periods a little differently.
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { sample } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";
const { history } = readPool({ accounts: 4, people: 8, weeks: 2 });
for (const most of [0, 1, 300, 1000, 5000, 60_000, -1]) {
  const cache: any = new Map();
  const rows = history.map((row: any, n: number) => { const by = most === -1 ? ((n * 7919) % 1000) - (n % 2) * 1000 : most ? (n * 7919) % (most + 1) : 0; return sample(row.at, row.routes.map((r: any) => ({ ...r, windows: r.windows.map((w: any) => ({ ...w, resetAt: w.resetAt === null ? null : w.resetAt + by })) })), cache); });
  const evidence = evidenceFor(rows, 8), plan = prepareCapacity(evidence, [], false, true);
  const row: any = projectCapacity(plan.request, plan.verify, "exhausted").stages[0]!.providers[0], dial: any = gaugeView(prepareCapacity(evidence, [], true)).providers[0];
  console.log(`DATES move by ${most === -1 ? "a fraction of a second, or a second less" : `up to ${most} ms`} | accounts ${row.required ?? "none"}${row.minimumAccounts ? `, at least ${row.minimumAccounts}` : ""}, ${row.quality}: ${row.reason ?? "fine"} | dial ${dial.state} ${dial.sparePercent ?? "none"} ${dial.reason ?? ""}`);
}
