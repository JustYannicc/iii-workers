// What this commit's planner says of the four made-up weeks that an installed pool is given, against the figures the
// installed run expects: node tests/release-pass-plan.ts <pool14.mjs> <figures.json> [seed …]. No pool and no database.
// Balances and reservations are worked out as the collector does it.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { Schema } from "effect";
import { spendable } from "pool-routing";

import type { LayoutCache } from "../src/capture-layout.ts";
import { counterName } from "../src/capture-layout.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Route } from "./claude-data.ts";
import { sample, start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const WEEKS = 4 * 7 * 86_400_000;
const PEOPLE = 3;
const MORE = 20;
type MadeWindow = Omit<
  Route["windows"][number],
  "limit" | "periodMs" | "reserved" | "unit"
> & {
  readonly limit: number;
  readonly periodMs: number;
  readonly unit: "basis_points";
};
type MadeRoute = Omit<Route, "streams" | "windows"> & {
  readonly windows: readonly MadeWindow[];
};
interface Charge {
  readonly amount: number;
  readonly bucket: string;
  readonly metered: boolean;
  readonly provider: string;
  readonly resetAt: number;
  readonly settledAt: number | null;
  readonly unit: "basis_points";
}
interface Weeks {
  readonly bookingsAt: (at: number) => {
    readonly charges: readonly Charge[];
    readonly streams: readonly {
      readonly account: string;
      readonly count: number;
    }[];
  };
  readonly observations: () => Iterable<{
    readonly at: number;
    readonly routes: readonly MadeRoute[];
  }>;
  readonly isCurrent: (route: MadeRoute, at: number) => boolean;
  readonly waitingAt: (at: number) => readonly { readonly account: string }[];
}
interface Seeds {
  readonly weeksOf: (seed: string, start: number) => Weeks;
}
// The seeds are plain JavaScript beside the installed driver.
const isSeeds = (value: unknown): value is Seeds =>
  typeof value === "object" && value !== null && "weeksOf" in value;
const figures = Schema.Record(
  Schema.String,
  Schema.Struct({
    dial: Schema.Array(Schema.NullOr(Schema.Int)),
    forecast: Schema.Array(Schema.NullOr(Schema.Int)),
    least: Schema.Array(Schema.NullOr(Schema.Int)),
    more: Schema.Array(Schema.NullOr(Schema.Int)),
    "more least": Schema.Array(Schema.NullOr(Schema.Int)),
  })
);

const [seedsFile = "", figuresFile = "", ...asked] = process.argv.slice(2);
const seeds: unknown = await import(pathToFileURL(seedsFile).href);
if (!isSeeds(seeds)) {
  throw new Error("These are no seeds");
}
const wanted = Schema.decodeUnknownSync(Schema.fromJsonString(figures))(
  readFileSync(figuresFile, "utf-8")
);

/** The minute as Watch stores it. `now`: accounts that wait although the seed says nothing of it. */
const stored = (
  weeks: Weeks,
  at: number,
  routes: readonly MadeRoute[],
  cache: LayoutCache,
  now: readonly string[] = []
) => {
  const { charges, streams } = weeks.bookingsAt(at);
  const waiting = new Set([
    ...weeks.waitingAt(at).map((w) => w.account),
    ...now,
  ]);
  const settled = charges.filter(({ settledAt }) => settledAt !== null);
  return sample(
    at,
    routes.map((route) => {
      const isRead = weeks.isCurrent(route, at);
      // Aliases and restrictions belong to the pool's routes, never to a stored minute.
      return {
        account: route.account,
        billing: route.billing,
        connected: route.connected,
        healthy: isRead && route.healthy && !waiting.has(route.account),
        maxStreams: route.maxStreams,
        model: route.model,
        observedAt: route.observedAt,
        provider: route.provider,
        streams: streams.filter(({ account }) => account === route.account)
          .length,
        ...(!isRead && { unavailable: true as const }),
        windows: isRead
          ? route.windows.map((window) => {
              const left = (booked: readonly Charge[]) =>
                spendable(route.provider, window, {
                  charges: booked,
                  streams: [],
                });
              const remaining = left(settled);
              return {
                ...window,
                ...counterName(route.provider, window.bucket),
                remaining,
                reserved: remaining - left(charges),
              };
            })
          : [],
      };
    }),
    cache
  );
};

const answersOf = (seed: string, waitsNow: readonly string[]) => {
  const weeks = seeds.weeksOf(seed, start);
  const cache: LayoutCache = new Map();
  const history = [];
  let last: readonly MadeRoute[] = [];
  for (const { at, routes } of weeks.observations()) {
    history.push(stored(weeks, at, routes, cache));
    last = routes;
  }
  // The pool starts right after these weeks, and its first reading shows the limits that ended meanwhile whole.
  const now = start + WEEKS;
  const first = last.map((route) => ({
    ...route,
    observedAt: now,
    windows: route.windows.map((window) => {
      const isOver = window.resetAt !== null && window.resetAt <= now;
      return {
        ...window,
        observedAt: now,
        remaining: isOver ? window.limit : window.remaining,
        resetAt: isOver ? now + window.periodMs : window.resetAt,
      };
    }),
  }));
  history.push(stored(weeks, now, first, cache, waitsNow));
  const evidence = evidenceFor(history, PEOPLE, "claude", "claude-a");
  const asOperatorsStart = {
    ...evidence,
    now,
    policy: {
      ...evidence.policy,
      prices: ["claude", "codex"].map((provider) => ({
        equivalentAccount: `${provider}-a`,
        fixedMonthlyUsd: null,
        monthlyUsdPerAccount: null,
        priceAsOf: null,
        provider,
      })),
    },
  };
  const { request, verify } = prepareCapacity(
    asOperatorsStart,
    [MORE],
    false,
    true
  );
  const { stages } = projectCapacity(request, verify, "exhausted");
  const each = (provider: string, figure: "minimumAccounts" | "required") =>
    stages.map(
      ({ providers }) =>
        providers.find((row) => row.provider === provider)?.[figure] ?? null
    );
  const required = each("claude", "required");
  const least = each("codex", "minimumAccounts");
  const dials = gaugeView(prepareCapacity(asOperatorsStart, [], true));
  const reasons = [
    ...stages.flatMap(({ providers }) => providers.map(({ reason }) => reason)),
    ...dials.providers.map((row) => ("reason" in row ? row.reason : null)),
  ].filter((reason) => reason !== null && reason !== undefined);
  return {
    figures: {
      dial: dials.providers.map((row) =>
        "sparePercent" in row ? row.sparePercent : null
      ),
      forecast: required.slice(0, 1),
      least: least.slice(0, 1),
      more: required,
      "more least": least,
    },
    reasons: [...new Set(reasons)],
  };
};

for (const seed of asked.length > 0 ? asked : Object.keys(wanted)) {
  // In `waits` one account of each provider also waits right now. That has to change no figure.
  const each = seed === "waits" ? [[], ["claude-a", "codex-c"]] : [[]];
  for (const waitsNow of each) {
    const { figures: seen, reasons } = answersOf(seed, waitsNow);
    const isSame = isDeepStrictEqual(seen, wanted[seed]);
    process.stdout.write(
      `${isSame ? "AS EXPECTED" : "ANOTHER FIGURE"} ${seed}${waitsNow.length > 0 ? ", one of each waits now" : ""} ${JSON.stringify(seen)}${isSame ? "" : ` wanted ${JSON.stringify(wanted[seed])}`} ${JSON.stringify(reasons)}\n`
    );
    if (!isSame) {
      process.exitCode = 1;
    }
  }
}
