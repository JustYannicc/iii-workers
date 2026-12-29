import assert from "node:assert/strict";

import { Effect } from "effect";
import {
  notVerified,
  quotaReasons,
  severalRequests,
} from "health-contract/forecast-view";
import { forGaugeReader } from "health-contract/gauges";
import { test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { published } from "../src/capacity-forecast.ts";
import { recapture } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { freshGauges, gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { minute, start } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";

const day = 1440 * minute;
const { history: calm } = readPool({
  accounts: 3,
  people: 6,
  rate: () => 1,
  weeks: 3,
});

interface Late {
  readonly five: number;
  readonly week?: number;
}
const fiveHours = (row: Reading) =>
  row.routes
    .find((r) => r.account === "account-0")
    ?.windows.find((w) => w.claudeWindow === "five_hour");

// The third week. One capture of a session shows all this use, the one before
// showed none of it. Whether one request made it or five, the captures are the same.
const shownAtOnce = ({ five, week = 700 }: Late, usual: readonly Reading[]) => {
  const from = usual.findIndex(
    (row, i) =>
      row.at >= start + 16 * day &&
      (fiveHours(row)?.resetAt ?? row.at) > row.at + 60 * minute &&
      fiveHours(usual[i - 1] ?? row)?.remaining === fiveHours(row)?.remaining
  );
  const opened = usual[from];
  assert.ok(opened);
  const session = fiveHours(opened)?.resetAt;
  const cache: LayoutCache = new Map();
  return usual.map((row, i) =>
    i < from || row.at >= start + 22 * day
      ? row
      : recapture(
          row,
          row.routes.map((r) =>
            r.account === "account-0"
              ? {
                  ...r,
                  windows: r.windows.map((w) => {
                    const own = w.claudeWindow === "five_hour";
                    const same = own
                      ? w.resetAt === session
                      : w.resetAt !== null && w.resetAt <= start + 21 * day;
                    return same
                      ? {
                          ...w,
                          remaining: Math.max(
                            0,
                            w.remaining - (own ? five : week)
                          ),
                        }
                      : w;
                  }),
                }
              : r
          ),
          cache
        )
  );
};

const evidence = (late: Late, people = 6, usual = calm): Evidence =>
  evidenceFor(shownAtOnce(late, usual), people);

const forecastOf = (input: Evidence, several = true, additions = [6]) => {
  const { request, verify } = prepareCapacity(input, additions, false, true);
  const projection = projectCapacity(request, verify, "exhausted");
  const page = Effect.runSync(
    published(projection, true, true, true, true, several)
  );
  return page.stages.map((stage) => stage.providers[0]);
};
const dialOf = (input: Evidence, several = true) =>
  forGaugeReader(gaugeView(prepareCapacity(input, [], true)), {
    accounts: true,
    apart: true,
    bounds: true,
    gaps: true,
    ...(several && { severalRequests: true as const }),
  }).providers[0];

const late = evidence({ five: 8600 });
const lateRows = forecastOf(late);
const lateDial = dialOf(late);
const fitting = evidence({ five: 7900 });
const fittingDial = dialOf(fitting);

test("use that no account has room for gives its reason and the week's least, never a number", () => {
  assert.equal(lateRows.length, 2);
  for (const row of lateRows) {
    assert.equal(row?.reason, severalRequests);
    assert.equal(row.quality, "review");
    assert.equal(row.required, null);
    assert.equal(row.additional, null);
    assert.equal(row.minimumAccounts, 1);
  }
  assert.ok(lateDial?.state === "unavailable");
  assert.equal(lateDial.reason, severalRequests);
  assert.notEqual(lateDial.observedAt, null);
});

test("a reader that doesn't know the reason gets what it got before", () => {
  for (const [i, row] of forecastOf(late, false).entries()) {
    const {
      exactNotComputed: _exact,
      minimumAccounts: _minimum,
      ...known
    } = lateRows[i] ?? assert.fail("No row");
    assert.deepEqual(row, { ...known, reason: notVerified });
  }
  assert.ok(lateDial?.state === "unavailable");
  const { reason: _reason, ...known } = lateDial;
  assert.deepEqual(dialOf(late, false), known);
});

test("beside an account kept apart, older readers get what they got before too", () => {
  const { request, verify } = prepareCapacity(late, [], false);
  const projection = projectCapacity(request, verify);
  const beside = {
    ...projection,
    stages: projection.stages.map((stage) => ({
      ...stage,
      providers: stage.providers.map((plan) => ({ ...plan, apart: 1 })),
    })),
  };
  const shown = (apart: boolean, several = false) =>
    Effect.runSync(published(beside, true, apart, true, true, several))
      .stages[0]?.providers[0];
  assert.equal(shown(true, true)?.reason, severalRequests);
  assert.equal(shown(true)?.reason, notVerified);
  assert.equal(shown(true)?.apart, 1);
  assert.equal(shown(false)?.reason, quotaReasons.unknown);

  const row = {
    observedAt: start,
    provider: "claude",
    state: "unavailable",
  } as const;
  const view = {
    providers: [{ ...row, apart: 1, reason: severalRequests }],
  };
  assert.deepEqual(forGaugeReader(view, {}).providers, [row]);
  assert.deepEqual(forGaugeReader(view, { apart: true }).providers, [
    { ...row, apart: 1 },
  ]);
});

test("the dial's reason is about closed weeks, so it does not age with the reading", () => {
  const row = {
    observedAt: start,
    provider: "claude",
    state: "unavailable",
  } as const;
  const later = start + 5 * minute;
  const kept = { providers: [{ ...row, reason: severalRequests }] };
  assert.deepEqual(freshGauges(kept, later), kept);
  const [other] = freshGauges(
    { providers: [{ ...row, reason: quotaReasons.reset }] },
    later
  ).providers;
  assert.equal(other?.state, "stale");
});

test("use that just fits beside the reserve is still one load with a number", () => {
  const [row] = forecastOf(fitting, true, []);
  assert.equal(row?.quality, "ready");
  assert.equal(row.reason, null);
  assert.ok((row.required ?? 0) >= 3);
});

test("use that just fits beside the reserve keeps its dial", () => {
  assert.ok(fittingDial && "sparePercent" in fittingDial);
});

// One more account is busy in each week.
const { history } = readPool({
  accounts: 3,
  people: 6,
  rate: (at, account) => (account < at ? 2 : 1),
});
const [exact, several] = [7900, 8600].map((five) =>
  forecastOf(evidence({ five }, 6, history), true, [12])
);

test("the week's least leaves growth out and stays below the number of the same week", () => {
  assert.ok(exact && several);
  for (const [i, row] of several.entries()) {
    assert.equal(row?.reason, severalRequests);
    const [least = 0, number] = [row.minimumAccounts, exact[i]?.required];
    assert.ok(least > 0 && least < (number ?? 0), `${least} of ${number}`);
  }
  // With growth it would be seven.
  assert.equal(several.at(-1)?.minimumAccounts, 5);
});

test("one or two people get the reason without a least", () => {
  const rows = forecastOf(evidence({ five: 8600 }, 2), true, []);
  assert.equal(rows[0]?.reason, severalRequests);
  assert.equal(rows[0].minimumAccounts, undefined);
});

test("a week that one load exhausts is no question of five hours", () => {
  const input = evidence({ five: 8600, week: 8100 });
  const [rows, dial] = [forecastOf(input, true, []), dialOf(input)];
  assert.equal(rows[0]?.reason, notVerified);
  assert.ok(dial?.state === "unavailable");
  assert.equal(dial.reason, undefined);
});

test("such a pool raises no warning to buy accounts", () => {
  const { request, verify } = prepareCapacity(
    evidence({ five: 8600 }),
    [],
    false
  );
  const projection = projectCapacity(request, verify);
  assert.equal(projection.stages[0]?.providers[0]?.reason, severalRequests);
  const signals = alerts({
    annualLimit: null,
    breaches: new Set(["claude"]),
    failures: null,
    missing: false,
    projection,
    status: {
      asOf: start,
      incidents: [],
      providers: [
        {
          deficit: null,
          exhaustionAt: null,
          healthy: 3,
          nextResetAt: null,
          paid: 3,
          provider: "claude",
          state: "healthy",
          unit: null,
        },
      ],
    },
  });
  assert.ok(signals.every((signal) => signal.kind !== "reserve"));
});
