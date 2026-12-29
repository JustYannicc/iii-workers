import { planReadings } from "../src/plan-readings.ts";
import { make } from "./big-pools/make.ts";
import { start } from "./claude-data.ts";
import { hadRoom } from "./unsealed-quarters.ts";

const quarter = 900_000;
const [seed = 1] = process.argv.slice(2).map(Number);
const pool = make(seed);
const { rows } = planReadings(pool.history);
let shown = 0;
let missed = 0;
const seen = new Set<number>();
for (const at of pool.refusedAt) {
  const b = Math.floor(at / quarter) * quarter;
  if (at < start || at >= pool.until || seen.has(b)) {
    continue;
  }
  seen.add(b);
  const near = rows.filter(
    (r) => r.at >= b - 300_000 && r.at < b + quarter + 300_000
  );
  if (!hadRoom("claude", [b], near)) {
    continue;
  }
  missed += 1;
  if (shown > 5) {
    continue;
  }
  const row = rows.findLast((r) => r.at <= at);
  const all = [
    ...new Map((row?.routes ?? []).map((r) => [r.account, r])).values(),
  ];
  const waits = pool.waits
    .map((l, a) => (l.some((w) => w.from <= at && at < w.to) ? a : -1))
    .filter((a) => a >= 0);
  console.log(
    `LOOK ${seed} ${((at - start) / 3_600_000).toFixed(3)} h booked ${pool.cfg.booked} | waits kept in the pool ${waits.join(",") || "none"} | ${all.map((r) => `${r.healthy ? "" : "!"}${r.waits ? "w" : ""}${r.windows.map((w) => (w.remaining / 100).toFixed(0)).join("/")}`).join(" ")}`
  );
  shown += 1;
}
console.log(
  `LOOK ${seed} all | refused quarters ${seen.size} said nobody ${missed} | settled ${pool.settled} after ${pool.passes}`
);
