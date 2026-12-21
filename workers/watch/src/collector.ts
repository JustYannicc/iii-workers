import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
// Only the gateway writes these rows, in the transaction that checked its generation.
// No iii function takes an inventory, a principal, or a credential.
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { consistentBuckets, spendable } from "pool-routing";
import type { Route, Snapshot } from "pool-routing";

import { aliases, invalidHistory } from "./aliases.ts";
import type { Aliases } from "./aliases.ts";
import { RecordedMinute } from "./contracts.ts";
import { WatchUnavailable } from "./failure.ts";
import { minute, quarter } from "./page-quarters.ts";
import { ranks, withPosition } from "./reading-order.ts";

export { initializeHistory as initialize } from "./aliases.ts";
export { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

const serialize = Schema.encodeEffect(Schema.fromJsonString(RecordedMinute));
const deserialize = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RecordedMinute)
);

interface Capability {
  readonly provider: string;
  readonly account: string;
  readonly status: string;
  readonly method?: string;
}

class TimestampConflict extends Schema.TaggedError<TimestampConflict>()(
  "TimestampConflict",
  {}
) {}

const insert = (
  names: Aliases,
  at: number,
  payload: string,
  order: readonly number[]
) =>
  Effect.gen(function* saveReading() {
    const sql = yield* SqlClient.SqlClient;
    const proof = names.order.seal(at, payload, order);
    const inserted =
      yield* sql`INSERT INTO watch_readings(at_ms, payload, proof) VALUES (${at}, ${payload}, ${proof})
      ON CONFLICT (at_ms) DO NOTHING RETURNING 1`;
    if (!inserted.length) {
      const [prior] = yield* sql<{
        proof: string;
      }>`SELECT proof FROM watch_readings WHERE at_ms=${at} AND payload=${payload}`;
      if (!prior) {
        return yield* new TimestampConflict();
      }
      const previous = yield* Effect.try({
        try: () => names.order.open(at, payload, prior.proof),
        catch: invalidHistory,
      });
      if (JSON.stringify(previous) !== JSON.stringify(order)) {
        return yield* new TimestampConflict();
      }
    }
  });

type Cadence = "regular" | "extra";
const timing = (cadence: Cadence | undefined) =>
  cadence === undefined ? {} : { regular: cadence === "regular" };

const insertUnavailable = (names: Aliases, at: number, cadence?: Cadence) =>
  Effect.gen(function* emptyReading() {
    const payload = yield* serialize({
      at,
      ...timing(cadence),
      unavailable: true,
      routes: [],
    });
    yield* insert(names, at, payload, []);
  });

// A failed inventory read has no balances, account labels or driver details.
// A failed write is never retried as a failed read.
export const captureUnavailable = (token: Generation, cadence?: Cadence) =>
  fenced(
    token,
    Effect.gen(function* recordFailure() {
      const names = yield* aliases;
      const at = yield* Clock.currentTimeMillis;
      yield* insertUnavailable(names, at, cadence);
    })
  ).pipe(
    privateSql,
    Effect.mapError(
      () => new WatchUnavailable({ message: "Quota capture unavailable" })
    )
  );

/** A slot whose balances Watch keeps: connected and serving. A `not_rotated`
 * slot still serves on its old credential and the gateway still routes to it,
 * so it reads exactly as `connected`: Watch stores and publishes the two
 * identically, and only the proxy's own capability answer names the status. */
export const keepsBalances = (status: string) =>
  status === "connected" || status === "not_rotated";

const observation = (route: Route, capabilities: readonly Capability[]) => {
  const matches = capabilities.filter(
    (row) => row.provider === route.provider && row.account === route.account
  );
  const [state] = matches;
  if (matches.length === 1 && state) {
    if (state.status === "unsupported" || state.status === "inactive") {
      return;
    }
    if (
      state.method === undefined ||
      state.method === "loopback" ||
      state.method === "service"
    ) {
      if (state.status === "disconnected") {
        return "disconnected";
      }
      if (keepsBalances(state.status) && route.connected) {
        return "connected";
      }
    }
  }
  return "unavailable";
};

/** `capabilitiesAt` is when the caller read `capabilities`. A disconnected or
 * unreadable slot is dated then, not when a delayed write reaches the table.
 * The caller bounds how old it may be, through `validAt`. */
export const capture = (
  routes: readonly Route[],
  snapshot: Snapshot,
  capabilities: readonly Capability[],
  cadence?: Cadence,
  validAt?: (at: number) => boolean,
  capabilitiesAt?: number
) =>
  Effect.gen(function* recordMinute() {
    const names = yield* aliases;
    const at = yield* Clock.currentTimeMillis;
    // An alias lookup can outlast the evidence. Decide at the timestamp
    // being stored, before either kind of reading reaches the database.
    if (
      (validAt !== undefined && !validAt(at)) ||
      (capabilitiesAt !== undefined &&
        !(
          Number.isSafeInteger(capabilitiesAt) &&
          capabilitiesAt >= 0 &&
          capabilitiesAt <= at
        ))
    ) {
      return yield* insertUnavailable(names, at, cadence);
    }
    const stateAt = capabilitiesAt ?? at;
    if (
      routes.some(
        (route) =>
          route.provider === "pool" ||
          !/^[a-zA-Z0-9._:-]{1,96}$/u.test(route.provider)
      )
    ) {
      return yield* invalidHistory();
    }
    const available = routes.flatMap((route) => {
      if (route.restriction !== null || route.inactive === true) {
        return [];
      }
      const state = observation(route, capabilities);
      if (state === undefined) {
        return [];
      }
      if (state === "connected") {
        return [{ ...route, unavailable: false }];
      }
      return [
        {
          ...route,
          connected: false,
          healthy: false,
          observedAt: stateAt,
          windows: [],
          unavailable: state === "unavailable",
        },
      ];
    });
    // Validate the complete accounting inventory before dropping inactive keys.
    // Pending project charges stay in the snapshot even after a key retires.
    const groups = Map.groupBy(routes, (route) => route.provider);
    const inconsistent = new Set(
      [...groups].flatMap(([provider, group]) =>
        consistentBuckets(group) ? [] : [provider]
      )
    );
    const settled: Snapshot = {
      streams: [],
      charges: snapshot.charges.filter((charge) => charge.settledAt !== null),
    };
    const payload = yield* serialize({
      at,
      ...timing(cadence),
      routes: available.map((route) => {
        const active = snapshot.streams.find(
          (row) =>
            row.provider === route.provider && row.account === route.account
        );
        const reading = {
          account: names.account(route.provider, route.account),
          billing: route.billing,
          connected: route.connected,
          healthy:
            !inconsistent.has(route.provider) &&
            route.healthy &&
            (active?.retryAt ?? 0) <= at,
          maxStreams: route.maxStreams,
          model: route.model,
          observedAt: route.observedAt,
          provider: route.provider,
          streams: active?.count ?? 0,
          windows: route.windows.map((w) => {
            const remaining = spendable(route.provider, w, settled);
            const sample = {
              bucket: names.bucket(route.provider, w.bucket),
              kind: w.kind,
              limit: w.limit,
              observedAt: w.observedAt,
              periodMs: w.periodMs,
              remaining,
              reserved: remaining - spendable(route.provider, w, snapshot),
              resetAt: w.resetAt,
              shared: w.shared,
              unit: w.unit,
            };
            const measured =
              w.cadence === undefined
                ? sample
                : { ...sample, cadence: w.cadence };
            return w.timeZone === undefined
              ? measured
              : { ...measured, timeZone: w.timeZone };
          }),
        };
        return route.unavailable
          ? { ...reading, unavailable: true as const }
          : reading;
      }),
    });
    yield* insert(names, at, payload, ranks(available));
  }).pipe(
    privateSql,
    Effect.mapError(
      () => new WatchUnavailable({ message: "Quota capture unavailable" })
    )
  );

/** A reset can fall between two regular samples. Preserve both sides of it. */
export const readings = (
  from: number,
  through: number,
  scope: "all" | "closes" = "all"
) =>
  Effect.gen(function* readRange() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const rows = yield* sql<{
      readonly at_ms: string | number;
      readonly proof: string;
      readonly payload: string;
    }>`
      SELECT at_ms, proof, payload FROM watch_readings
      WHERE at_ms >= ${from} AND at_ms <= ${through}
      ${scope === "closes" ? sql`AND (at_ms + ${minute - 1}) % ${quarter} < ${minute}` : sql``}
      ORDER BY at_ms`;
    return yield* Effect.all(
      rows.map((row) =>
        Effect.gen(function* verifyMinute() {
          const at = Number(row.at_ms);
          const order = yield* Effect.try({
            try: () => names.order.open(at, row.payload, row.proof),
            catch: invalidHistory,
          });
          if (!Number.isSafeInteger(at)) {
            return yield* invalidHistory();
          }
          const sample = yield* deserialize(row.payload);
          if (sample.at !== at || order.length !== sample.routes.length) {
            return yield* invalidHistory();
          }
          for (const [index, route] of sample.routes.entries()) {
            const rank = order[index];
            if (rank === undefined || rank >= order.length) {
              return yield* invalidHistory();
            }
            withPosition(route, rank);
          }
          return sample;
        })
      )
    );
  });

export const expire = (before: number) =>
  Effect.gen(function* expireBefore() {
    const sql = yield* SqlClient.SqlClient;
    yield* aliases;
    yield* sql`DELETE FROM watch_readings WHERE at_ms < ${before}`;
  });
