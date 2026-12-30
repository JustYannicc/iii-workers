// The forecast and the dial of one pool, with and without lost captures, in turns:
//   node gap-time.ts <seed> <captures lost> <pairs>
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { make } from "./big-pools/make.ts";
import { evidenceFor } from "./session-pools.ts";

const [seed = 1, lost = 1, pairs = 12] = process.argv.slice(2).map(Number);
const { cfg, history } = make(seed);
const planned = (gap: boolean) => {
  // Ten days in, at any time. The gap has to be filled, or nothing is measured.
  const own = gap
    ? history.filter((_, i) => i < 15_000 || i >= 15_000 + lost)
    : history;
  const evidence = evidenceFor(own, cfg.people, "claude", "slot-0");
  const began = performance.now();
  const plan = prepareCapacity(evidence, [cfg.people], false, true);
  const { stages } = projectCapacity(plan.request, plan.verify, "exhausted");
  gaugeView(prepareCapacity(evidence, [], true));
  const ms = performance.now() - began;
  if ((stages[0]?.providers[0]?.required ?? null) === null) {
    throw new Error("No exact number, so nothing to compare");
  }
  return ms;
};
const middle = (list: readonly number[]) => {
  const own = list.toSorted((a, b) => a - b);
  const half = Math.floor(own.length / 2);
  return own.length % 2 === 1
    ? (own[half] ?? 0)
    : ((own[half - 1] ?? 0) + (own[half] ?? 0)) / 2;
};

// The first plan of each kind only warms up.
planned(false);
planned(true);
const without: number[] = [];
const withGap: number[] = [];
for (let i = 0; i < pairs; i += 1) {
  // Neither is always first.
  for (const gap of i % 2 === 0 ? [false, true] : [true, false]) {
    (gap ? withGap : without).push(planned(gap));
  }
  console.log(
    `PAIR ${i + 1} without ${without[i]?.toFixed(0)} with ${withGap[i]?.toFixed(0)} ms`
  );
}
const more = withGap.map((ms, i) => ms - (without[i] ?? 0));
const difference = middle(withGap) - middle(without);
console.log(
  `TIME seed ${seed} accounts ${cfg.accounts} weeks ${cfg.weeks} lost ${lost} | median without ${middle(without).toFixed(0)} with ${middle(withGap).toFixed(0)} difference ${difference.toFixed(0)} ms | worst pair ${Math.max(...more).toFixed(0)} ms, best ${Math.min(...more).toFixed(0)} ms`
);
process.exitCode = difference <= 500 ? 0 : 1;
