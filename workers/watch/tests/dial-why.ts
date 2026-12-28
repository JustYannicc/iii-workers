// Why the dial of a pool with waits is so dark: the true spare share by each order, and where the plan fails.
import { make, truthOf } from "./waits-sweep.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { evidenceFor } from "./session-pools.ts";
import { start } from "./claude-data.ts";
const [kind, ...seeds] = process.argv.slice(2);
for (const seed of seeds.map(Number)) {
  const pool = make(seed, kind), t = truthOf(pool, 1), plan = prepareCapacity(evidenceFor(pool.history, pool.cfg.people, "claude", "slot-0"), [], true), row: any = gaugeView(plan).providers[0];
  const hours = (at: number) => ((at - start) / 3_600_000).toFixed(2);
  console.log(`${kind} ${seed} | dial ${row.sparePercent} binding ${row.window} ${row.bindingAt ? hours(row.bindingAt) : ""} | true: pool's order ${t.free("rate")}, fullest ${t.free("fullest")}, freest ${t.free("free")}`);
  const at = row.bindingAt ?? 0;
  for (const [a, list] of pool.waits.entries()) for (const w of list) console.log(`   account ${a} waits ${hours(w.from)} to ${hours(w.to)}${at >= w.from && at < w.to ? "  <- binding" : ""}`);
  const busy = new Map<number, number[]>();
  for (const r of pool.requests) if (r.at > at - 3 * 3_600_000 && r.at <= at + 60_000) { const x = busy.get(r.account) ?? [0, 0, 0]; x[0]! += 1; x[1]! += r.five; x[2] = Math.max(x[2]!, r.five); busy.set(r.account, x); }
  console.log("   last three hours before it, requests / five-hour units / largest:", JSON.stringify([...busy].map(([a, x]) => [a, x[0], Math.round(x[1]!), Math.round(x[2]!)])));
}
