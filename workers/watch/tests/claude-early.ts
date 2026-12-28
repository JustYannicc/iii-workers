// One made-up Claude pool of four accounts, five full weeks and half an hour. Limits are emptied ahead of their dates,
// or a session shows as not started some minutes before its date. The dates themselves are steady.
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { sample, start } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";
const minute = 60_000, day = 1440 * minute, week = 7 * day, five = 300 * minute;
const { history } = readPool({ accounts: 4, people: 8, weeks: 5 });
const show = (name: string, change: (rows: any[]) => void) => {
  const rows: any[] = history.map((row: any) => ({ at: row.at, routes: row.routes.map((r: any) => ({ ...r, windows: r.windows.map((w: any) => ({ ...w })) })) })), cache: any = new Map(); change(rows);
  const evidence = evidenceFor(rows.map((r) => sample(r.at, r.routes, cache)), 8), plan = prepareCapacity(evidence, [], false, true);
  const row: any = projectCapacity(plan.request, plan.verify, "exhausted").stages[0]!.providers[0], dial: any = gaugeView(prepareCapacity(evidence, [], true)).providers[0];
  console.log(`EARLY ${name} | accounts ${row.required ?? "none"}${row.minimumAccounts ? `, at least ${row.minimumAccounts}` : ""}, ${row.quality}: ${row.reason ?? "fine"} | dial ${dial.state} ${dial.sparePercent ?? "none"} ${dial.upperBound ? "at most" : ""} ${dial.reason ?? ""}`);
};
// What an account had used by then comes back, until each period's own end. The dates stay.
const empty = (from: number, accounts: readonly string[] | undefined, weekToo = true) => (rows: any[]) => {
  const back = new Map<string, { end: number | null; used: number }>();
  for (const row of rows) for (const r of row.routes) if (!accounts || accounts.includes(r.account)) for (const w of r.windows) {
    if (!weekToo && w.periodMs === week) continue;
    if (row.at < from) back.set(w.bucket, { end: w.resetAt, used: 10_000 - w.remaining });
    else { const own = back.get(w.bucket); if (own && own.end !== null && own.end === w.resetAt) { w.remaining = Math.min(10_000, w.remaining + own.used); if (w.periodMs === five && w.remaining === 10_000) w.resetAt = null; } }
  }
};
show("never", () => undefined);
for (const n of [0, 1, 2, 3, 4]) show(`everybody's limits, ${5 - n} weeks ago`, empty(start + n * week + 3 * day + 600 * minute, undefined));
show("everybody's limits, this week", empty(start + 5 * week + 10 * minute, undefined));
show("one account's limits, last week", empty(start + 4 * week + 3 * day + 600 * minute, ["account-1"]));
show("one account's five hours, last week", empty(start + 4 * week + 3 * day + 600 * minute, ["account-1"], false));
show("one account's limits an hour into the week, last week", empty(start + 4 * week + 60 * minute, ["account-1"]));
for (const n of [1, 2, 3, 5]) show(`every session gone ${n} minutes before its date`, (rows) => { for (const row of rows) for (const r of row.routes) for (const w of r.windows) if (w.periodMs === five && w.resetAt !== null && w.resetAt - r.observedAt <= n * minute) { w.remaining = 10_000; w.resetAt = null; } });
