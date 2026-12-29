// Made-up Claude pools as close to a real one as we know it, each compared with
// what its maker knows:
//   node claude-big.ts <first seed> <how many>
// KIND, FIGURES, ROUNDS and MOST set one thing for all pools, to look for a cause,
// and SEES=0.7 hides some of the use from the plan.
//
// Half of the pools have FIGURES "answers": the proxy knows a limit from the
// answers to requests, each from before its own request, and from Claude's page
// twice an hour. What nobody saw before a period ended still counts as needed.
// The other half has "minute": an answer of the page every minute, up to 71 s old.
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { make } from "./big-pools/make.ts";
import type { Pool } from "./big-pools/make.ts";
import { item, sum } from "./big-pools/model.ts";
import { needOf } from "./big-pools/need.ts";
import { whyNone } from "./big-pools/why.ts";
import { evidenceFor } from "./session-pools.ts";

const say = (kind: string, seed: number | string, text: string) => {
  console.log(`${kind} seed ${seed} | ${text}`);
};
const hundredths = (value: number) => Math.round(value * 100) / 100;

const plansOf = (pool: Pool) => {
  const { cfg } = pool;
  // The team as it is, twice and three times as large. The largest pools only
  // grow to twice.
  const sizes = cfg.accounts > 25 ? 2 : 3;
  const evidence = evidenceFor(pool.history, cfg.people, "claude", "slot-0");
  const more = Array.from({ length: sizes - 1 }, () => cfg.people);
  const plan = prepareCapacity(evidence, more, false, true);
  const { stages } = projectCapacity(plan.request, plan.verify, "exhausted");
  const { providers } = gaugeView(prepareCapacity(evidence, [], true));
  return { dial: item(providers, 0), stages };
};
type Plans = ReturnType<typeof plansOf>;

// What it would need if the use that no figure ever showed hadn't happened.
const needShown = (pool: Pool, times: number) => {
  const requests = pool.requests.map((r) => ({
    ...r,
    five: r.shown[0] === false ? 0 : r.five,
    seven: r.shown[1] === false ? 0 : r.seven,
  }));
  return needOf({ ...pool, requests }, times).need("rate");
};

const compareSize = (
  seed: number,
  pool: Pool,
  stage: Plans["stages"][number],
  times: number
) => {
  if (stage.headcount !== pool.cfg.people * times) {
    throw new Error("Wrong team size");
  }
  const row = item(stage.providers, 0);
  const truth = needOf(pool, times);
  const rate = truth.need("rate");
  const least = Math.min(rate, truth.need("fullest"), truth.need("free"));
  const at = `${seed} x${times}`;
  const { required } = row;
  if (required === null) {
    say(
      "NONE",
      at,
      `needs ${least} routed ${rate} | minimum ${row.minimumAccounts ?? "none"} | ${row.quality}: ${row.reason}`
    );
    return false;
  }
  const cause =
    required < Math.max(rate, truth.week)
      ? ` | placed by the minute ${truth.asLoads()} shown ${needShown(pool, times)}`
      : "";
  say(
    "SIZE",
    at,
    `says ${required} needs ${least} routed ${rate} week ${truth.week} | lost ${truth.lost(required)} kept ${truth.kept(required)}${cause}`
  );
  return true;
};

const compareDial = (seed: number, pool: Pool, dial: Plans["dial"]) => {
  const truth = needOf(pool, 1);
  const routed = truth.free("rate");
  const best = Math.max(routed, truth.free("fullest"), truth.free("free"));
  const known = `| true ${best} routed ${routed}`;
  if ("sparePercent" in dial) {
    const bound = dial.upperBound === true ? " at most" : "";
    say(
      "DIAL",
      seed,
      `says ${dial.sparePercent} state ${dial.state}${bound} ${known}`
    );
    return true;
  }
  const reason = "reason" in dial ? dial.reason : undefined;
  say(
    "DIAL",
    seed,
    `says none state ${dial.state} ${known} | ${reason ?? "no reason shown"}`
  );
  return false;
};

const compare = (seed: number) => {
  const began = performance.now();
  const pool = make(seed);
  const { cfg, requests } = pool;
  const made = performance.now();
  const { dial, stages } = plansOf(pool);
  const planned = performance.now();
  const shown = {
    ...cfg,
    load: hundredths(cfg.load),
    ratio: hundredths(cfg.ratio),
  };
  const drawn = Object.entries(shown)
    .map(([name, value]) => `${name} ${value}`)
    .join(", ");
  say(
    "POOL",
    seed,
    `${drawn} | ${requests.length} requests, ${pool.unseen} unseen and ${pool.heavy} too heavy taken out`
  );
  const sized = stages.map((stage, i) => compareSize(seed, pool, stage, i + 1));
  const never = sum(
    requests.filter((r) => r.shown[0] === false).map((r) => r.five)
  );
  const share = (100 * never) / Math.max(1, sum(requests.map((r) => r.five)));
  say(
    "SEEN",
    seed,
    `${share.toFixed(2)} % of the five-hour use was never shown | waits ${pool.waits.flat().length}, refused to a person ${pool.nobody}`
  );
  const dialled = compareDial(seed, pool, dial);
  if (!dialled || sized.includes(false)) {
    say("WHY", seed, whyNone(pool));
  }
  const times = [made - began, planned - made, performance.now() - planned];
  const [make1, plan1, rest] = times.map(Math.round);
  say("TIME", seed, `made ${make1} planned ${plan1} compared ${rest} ms`);
};

const [first = 1, count = 1] = process.argv.slice(2).map(Number);
for (let seed = first; seed < first + count; seed += 1) {
  compare(seed);
}
console.log(`END ${count} of ${count}`);
