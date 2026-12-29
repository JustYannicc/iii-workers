// Every quarter in which a made-up pool refused somebody for lack of room, and
// what the readings in it say:
//   node gap-refused.ts <first seed> <how many>
import { planReadings } from "../src/plan-readings.ts";
import { make } from "./big-pools/make.ts";
import { MIN, item, random } from "./big-pools/model.ts";
import { start } from "./claude-data.ts";
import { hadRoom } from "./unsealed-quarters.ts";

const quarter = 15 * MIN;
const [first = 1, count = 1] = process.argv.slice(2).map(Number);
for (let seed = first; seed < first + count; seed += 1) {
  const pool = make(seed);
  const { cfg, until } = pool;
  const { rows } = planReadings(pool.history);
  const byQuarter = Map.groupBy(rows, (row) => Math.floor(row.at / quarter));
  const at = (bucket: number) => byQuarter.get(bucket / quarter) ?? [];
  // Nobody who takes a request waits.
  const calm = (bucket: number) =>
    at(bucket).every((row) =>
      row.routes.every((r) => r.healthy && r.waits !== true)
    );
  const near = (from: number, to: number) =>
    rows.filter((row) => row.at >= from - 5 * MIN && row.at < to + 5 * MIN);
  const says = (bucket: number) =>
    hadRoom("claude", [bucket], near(bucket, bucket + quarter));
  const refused = new Set(
    pool.refusedAt
      .filter((own) => own >= start && own < until)
      .map((own) => Math.floor(own / quarter) * quarter)
  );
  const wrong = [...refused].filter(says);
  const strict = wrong.filter(calm);
  // A stop of 20 minutes that begins within a minute after somebody was refused.
  let [after, afterWrong] = [0, 0];
  const late = random(seed * 13 + 7);
  for (const own of pool.refusedAt) {
    if (own < start || own >= until - 40 * MIN || late() > 0.2) {
      continue;
    }
    const from = own + late() * MIN;
    const to = from + 20 * MIN;
    const missing: number[] = [];
    for (let b = Math.floor(from / quarter) * quarter; b <= to; b += quarter) {
      missing.push(b);
    }
    const left = near(item(missing, 0), to + quarter).filter(
      (row) => row.at <= from || row.at >= to
    );
    after += 1;
    afterWrong += Number(hadRoom("claude", missing, left));
  }
  // How often a stop at any time of the working day fails the condition.
  const draw = random(seed * 77 + 1);
  let [stops, fails, failsStrict] = [0, 0, 0];
  for (let n = 0; n < 100; n += 1) {
    const day = start + Math.floor(draw() * cfg.weeks * 7) * 24 * 60 * MIN;
    const from =
      Math.floor((day + (8 + 10 * draw()) * 60 * MIN) / quarter) * quarter;
    stops += 1;
    const both = [from, from + quarter];
    const ok = both.every(says);
    fails += Number(!ok);
    failsStrict += Number(!(ok && both.every(calm)));
  }
  console.log(
    `QUARTERS seed ${seed} | accounts ${cfg.accounts} booked ${cfg.booked} settled ${pool.settled} after ${pool.passes} figures ${cfg.figures} kind ${cfg.kind} load ${cfg.load.toFixed(2)} | refused ${refused.size} said nobody ${wrong.length} strict ${strict.length} | stop right after ${after} said nobody ${afterWrong} | stops ${stops} fail ${fails} strict ${failsStrict}${
      wrong.length > 0
        ? ` | ${wrong
            .slice(0, 3)
            .map((b) => ((b - start) / 3_600_000).toFixed(2))
            .join(" ")}`
        : ""
    }`
  );
}
console.log(`END ${count} of ${count}`);
