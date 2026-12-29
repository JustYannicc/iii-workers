// How much five-hour use the plan counts for a period that ends in a gap, beside
// the same pool without the gap:
//   node gap-totals.ts <first seed> <how many>
// BURST=1 lets the account take 30 points of its five hours between the last
// reading and their end. Whoever counts less than the pool without a gap is UNDER.
import { isFilled } from "../src/capture-format.ts";
import { completedWeeks } from "../src/history.ts";
import { planReadings } from "../src/plan-readings.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { fillShortGaps } from "../src/short-gaps.ts";
import { make } from "./big-pools/make.ts";
import { DAY, HOUR, item, random } from "./big-pools/model.ts";
import { start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

type Rows = Parameters<typeof fillShortGaps>[0];
const points = (value: number) => (value / 100).toFixed(1);

// What an account had used of five hours at the last reading before their end.
const usedAt = (rows: Rows, account: string, end: number) => {
  const last = rows.findLast(
    (row) =>
      row.at < end &&
      row.routes.some(
        (r) => r.account === account && r.windows[0]?.resetAt === end
      )
  );
  const own = last?.routes.find((r) => r.account === account)?.windows[0];
  return own ? 10_000 - own.remaining : undefined;
};

const compare = (seed: number) => {
  const plain = make(seed);
  const draw = random(seed * 6151 + 11);
  draw();
  const used = plain.requests.filter(
    ({ ends: [end] }) =>
      end !== undefined && end > start + DAY && end < plain.until - DAY
  );
  for (let n = 0; n < 8 && used.length > 0; n += 1) {
    const last = item(used, Math.floor(draw() * used.length));
    const [end = 0] = last.ends;
    const lost = 1 + (n % 2);
    const ats = plain.history.map((row) => row.at);
    // The end lies anywhere between the reading before the gap and the one after.
    const before =
      ats.findLastIndex((at) => at < end) - Math.floor(draw() * (lost + 1));
    const from = item(ats, before);
    const at = Math.floor(
      from + 1000 + draw() * Math.max(0, end - from - 2000)
    );
    const pool =
      process.env.BURST === "1"
        ? make(
            seed,
            [],
            [{ ...last, at, five: 3000, from: at - 500, own: 250, seven: 250 }]
          )
        : plain;
    const prepared = (history: Rows) =>
      settleBalances(planReadings(history).rows).rows;
    const rows = prepared(pool.history);
    // Lost before the plan prepares anything, as in a real pool.
    const own = fillShortGaps(
      prepared(pool.history.filter((_, i) => i <= before || i > before + lost)),
      {
        counted: new Set(["claude"]),
        reserve: 0.2,
        weeks: completedWeeks(
          evidenceFor(pool.history, pool.cfg.people).now,
          4,
          "UTC",
          1
        ),
      }
    );
    const label = `TOTAL seed ${seed} | lost${lost} end ${((end - from) / 1000).toFixed(0)} s after`;
    if (!own.some(isFilled)) {
      console.log(`${label} | bound`);
      continue;
    }
    const slot = `slot-${last.account}`;
    const [plan, twin] = [usedAt(own, slot, end), usedAt(rows, slot, end)];
    if (plan !== undefined && twin !== undefined) {
      console.log(
        `${label} | booked ${pool.cfg.booked} figures ${pool.cfg.figures} | plan ${points(plan)} twin ${points(twin)}${plan < twin ? " UNDER" : ""} at ${((end - start) / HOUR).toFixed(1)} h`
      );
    }
  }
};

const [first = 1, count = 1] = process.argv.slice(2).map(Number);
for (let seed = first; seed < first + count; seed += 1) {
  compare(seed);
}
console.log(`END ${count} of ${count}`);
