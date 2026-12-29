// How much five-hour use the plan counts for the periods that end in a gap, beside
// the same pool without one and beside the truth:
//   node gap-totals.ts <first seed> <how many>
import { isFilled } from "../src/capture-format.ts";
import { completedWeeks } from "../src/history.ts";
import { planReadings } from "../src/plan-readings.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { fillShortGaps } from "../src/short-gaps.ts";
import { make } from "./big-pools/make.ts";
import { DAY, FIVE, HOUR, MIN, random, sum } from "./big-pools/model.ts";
import { start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

type Rows = Parameters<typeof fillShortGaps>[0];

// What an account had left of five hours at the last reading before their end.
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

const points = (value: number) => (value / 100).toFixed(1);

const compare = (seed: number) => {
  const plain = make(seed);
  const draw = random(seed * 6151 + 11);
  draw();
  const ends = [
    ...new Set(
      plain.requests.flatMap(({ ends: [end] }) =>
        end !== undefined && end > start + DAY && end < plain.until - DAY
          ? [end]
          : []
      )
    ),
  ];
  for (let n = 0; n < 12; n += 1) {
    const end = ends[Math.floor(draw() * ends.length)];
    if (end === undefined) {
      break;
    }
    const works = n % 3 === 2;
    const long = (n % 3 === 0 ? 2 : 5 + Math.floor(15 * draw())) * MIN;
    const from = Math.floor(end - draw() * long);
    const stop = { from, to: from + long };
    const pool = works || n % 3 === 0 ? plain : make(seed, [stop]);
    const { cfg, history } = pool;
    const { rows: seen } = planReadings(history);
    const { rows } = settleBalances(seen);
    const keep = (list: Rows) =>
      list.filter((row) => row.at <= from || row.at >= stop.to);
    const evidence = evidenceFor(history, cfg.people);
    const { rows: own } = fillShortGaps(keep(rows), {
      counted: new Set(["claude"]),
      counters: evidence.counters,
      reserve: 0.2,
      seen: keep(seen),
      weeks: completedWeeks(evidence.now, 4, "UTC", 1),
    });
    const kind = ["minute", "stop", "works"][n % 3];
    if (!own.some(isFilled)) {
      console.log(`TOTAL seed ${seed} | ${kind} | bound`);
      continue;
    }
    const near = own.filter((row) => Math.abs(row.at - from) < FIVE);
    const twin = rows.filter((row) => Math.abs(row.at - from) < FIVE);
    for (let a = 0; a < cfg.accounts; a += 1) {
      const mine = pool.requests.filter((r) => r.account === a);
      const over = new Set(
        mine.flatMap(({ ends: [last] }) =>
          last !== undefined && last > from && last < stop.to ? [last] : []
        )
      );
      for (const last of over) {
        const used = usedAt(near, `slot-${a}`, last);
        const beside = usedAt(twin, `slot-${a}`, last);
        const truth = sum(
          mine.flatMap((r) => (r.ends[0] === last ? [r.five] : []))
        );
        if (used !== undefined && beside !== undefined) {
          console.log(
            `TOTAL seed ${seed} | ${kind} | booked ${cfg.booked} figures ${cfg.figures} | plan ${points(used)} twin ${points(beside)} true ${points(truth)} at ${((last - start) / HOUR).toFixed(1)} h`
          );
        }
      }
    }
  }
};

const [first = 1, count = 1] = process.argv.slice(2).map(Number);
for (let seed = first; seed < first + count; seed += 1) {
  compare(seed);
}
console.log(`END ${count} of ${count}`);
