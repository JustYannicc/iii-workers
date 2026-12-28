// One made-up Claude pool of four accounts, five full weeks and half an hour. One account waits after a refusal
// while a minute is stored: `healthy` is false then, and everything else of it is read as always.
import { recapture } from "../src/capture-format.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { start } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";
const minute = 60_000, day = 1440 * minute, week = 7 * day;
const { history } = readPool({ accounts: 4, people: 8, weeks: 5 });
const show = (name: string, waits: (at: number, index: number) => boolean) => {
  const cache: any = new Map(); let many = 0;
  const rows = history.map((row: any, i: number) => { if (!waits(row.at, i)) return row; many += 1; return recapture(row, row.routes.map((r: any) => (r.account === "account-1" ? { ...r, healthy: false } : r)), cache); });
  const evidence = evidenceFor(rows, 8), plan = prepareCapacity(evidence, [], false, true);
  const row: any = projectCapacity(plan.request, plan.verify, "exhausted").stages[0]!.providers[0], dial: any = gaugeView(prepareCapacity(evidence, [], true)).providers[0];
  console.log(`WAITS ${name} (${many} minutes stored so) | accounts ${row.required ?? "none"}${row.minimumAccounts ? `, at least ${row.minimumAccounts}` : ""}, ${row.quality}: ${row.reason ?? "fine"} | dial ${dial.state} ${dial.sparePercent ?? "none"} ${dial.upperBound ? "at most" : ""} ${dial.reason ?? ""}`);
};
const once = (from: number, long = 1) => (at: number) => at >= from && at < from + long * minute;
show("never", () => false);
for (const n of [0, 1, 2, 3, 4]) show(`one minute, ${5 - n} weeks ago`, once(start + n * week + 2 * day + 600 * minute));
show("one minute, this week", once(start + 5 * week + 10 * minute));
show("only the newest minute", (_at, i) => i === history.length - 1);
show("three hours, last week", once(start + 4 * week + 2 * day + 600 * minute, 180));
