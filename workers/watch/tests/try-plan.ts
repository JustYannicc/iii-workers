import { Effect } from "effect";

// What the page has to show in the installed run, asked of the planner itself. Copy to
// workers/watch/tests, together with the changed weeks.mjs as try-weeks.mjs, and run it with node.
import { published } from "../src/capacity-forecast.ts";
import { openCapture } from "../src/capture-format.ts";
import { packCapture } from "../src/capture-layout.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { ranks } from "../src/reading-order.ts";
import { start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";
import { bookings, current, debits, observations } from "./try-weeks.mjs";
import type { Route } from "./try-weeks.mjs";

const minute = 60_000;
const day = 1440 * minute;
const end = start + 28 * day;
const loads = debits(start);
const store = (
  at: number,
  routes: readonly (Route & { restriction?: null })[]
) => {
  const rows = routes.map(({ restriction: _r, ...route }) => ({
    ...route,
    streams: 0,
    ...(!current(route, at) && { healthy: false, unavailable: true as const }),
    windows: current(route, at)
      ? route.windows.map((w) => {
          const booked = bookings(at, loads).charges.filter(
            (c) => c.bucket === w.bucket
          );
          const sum = (settled: boolean) =>
            booked
              .filter((c) => (c.settledAt !== null) === settled)
              .reduce((all, c) => all + c.amount, 0);
          return {
            ...w,
            remaining: w.remaining - sum(true),
            reserved: sum(false),
          };
        })
      : [],
  }));
  return openCapture(
    packCapture({ at, regular: true, routes: rows }),
    ranks(rows)
  );
};
const seeded = [...observations(start, loads)].map(({ at, routes }) =>
  store(at, routes)
);
// What the running pool reads after the four weeks: a tenth used, a week ahead.
const live = Array.from({ length: 600 }, (_, i) => {
  const at = end + (360 + i) * minute + 1000;
  return store(
    at,
    ["a1", "a2"].map((account) => ({
      account,
      billing: "quota",
      connected: true,
      healthy: true,
      maxStreams: 2,
      streams: 0,
      model: "gpt-5",
      observedAt: at - 20_000,
      provider: "codex",
      windows: [
        {
          bucket: `proof-${account}-secondary`,
          cadence: "fixed",
          kind: "quota",
          limit: 10_000,
          observedAt: at - 20_000,
          periodMs: 7 * day,
          remaining: 9000,
          reserved: 0,
          resetAt: end + 359 * minute + 7 * day,
          shared: false,
          unit: "basis_points",
        },
      ],
    }))
  );
});
const whole = evidenceFor([...seeded, ...live], 3, "codex", "a1");
const ask = (name: string, input: typeof whole) => {
  const { request, verify } = prepareCapacity(input, [3], false, true);
  const page = Effect.runSync(
    published(
      projectCapacity(request, verify, "exhausted"),
      true,
      true,
      true,
      true
    )
  );
  for (const stage of page.stages) {
    console.log(name, stage.headcount, JSON.stringify(stage.providers[0]));
  }
  console.log(
    name,
    JSON.stringify(gaugeView(prepareCapacity(input, [], true)).providers[0])
  );
};
ask("whole", whole);
const lostAt = end - 9 * day + 600 * minute;
// The capture of the driver: the first that shows the request at 13 seconds past ten.
const ended = lostAt + 13_000;
const first = Array.from({ length: 6 }, (_, i) => lostAt + i * minute).find(
  (at) => at - ((((at - start) / minute) * 17) % 72) * 1000 >= ended
);
const one = { ...whole, history: whole.history.filter((r) => r.at !== first) };
console.log("lost", ((first ?? 0) - lostAt) / minute, "minutes after ten");
ask("lost", one);
const stop = end - 2 * day + 600 * minute;
const stopped = (input: typeof whole) => ({
  ...input,
  counters: input.counters.filter((row) => row.bucket !== stop),
  history: input.history.filter(
    (row) => row.at <= stop + 5 * minute || row.at >= stop + 8 * minute
  ),
});
ask("stop", stopped(one));
ask("stop alone", stopped(whole));
