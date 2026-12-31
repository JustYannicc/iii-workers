import { Clock, Effect, Logger, References, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { UnmeasuredProvider } from "health-contract/view";
// Only the gateway writes these rows, in the transaction that checked its generation.
// No iii function takes an inventory, a principal, or a credential.
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { consistentBuckets, spendable } from "pool-routing";
import type { Route, Snapshot } from "pool-routing";

import { aliases, invalidHistory } from "./aliases.ts";
import type { Aliases } from "./aliases.ts";
import {
  captureBytes,
  counterName,
  encodeCapture,
  modelLimit,
} from "./capture-layout.ts";
import type { LayoutCache } from "./capture-layout.ts";
import { RecordedMinute } from "./contracts.ts";
import { WatchUnavailable, invalidCapture } from "./failure.ts";
import { minute, quarter } from "./page-quarters.ts";
import { ranks } from "./reading-order.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, paidUsage } from "./readings.ts";
import { verifyReading } from "./stored-reading.ts";

export { initializeHistory as initialize } from "./aliases.ts";
export { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

const validate = Schema.encodeEffect(RecordedMinute);
const serialize = (sample: typeof RecordedMinute.Type) =>
  validate(sample).pipe(Effect.map(encodeCapture));
// The sampler suppresses driver output and caller loggers. Only this
// fixed diagnostic may escape. Clear inherited annotations and spans.
const refuseCapture = (
  reason: "models_per_account" | "model_label_bytes" | "capture_bytes"
) =>
  Effect.logWarning(`watch_capture_refused: ${reason}`).pipe(
    Effect.provideService(References.CurrentLogAnnotations, {
      watchCapture: reason,
    }),
    Effect.provideService(References.CurrentLogSpans, []),
    Effect.provideService(
      References.CurrentLoggers,
      new Set([Logger.defaultLogger])
    ),
    Effect.andThen(Effect.fail(new WatchUnavailable({ message: reason })))
  );

interface Capability {
  readonly hold?:
    | {
        readonly kind: "needs_reconciliation";
        readonly occurrence: string;
      }
    | { readonly kind: "admin_disconnected" };
  readonly unavailableReason?: "writer_unconfirmed";
  readonly provider: string;
  readonly account: string;
  readonly status: string;
  readonly method?: string;
  readonly observedAt?: number;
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
    if (Buffer.byteLength(payload) + proof.length > captureBytes) {
      return yield* refuseCapture("capture_bytes");
    }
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

// Zero is the explicit absence of evidence before the first observation.
// It can neither establish a disconnect nor confirm recovery.
export const coldCapability = (row: Capability) =>
  row.observedAt === 0 &&
  row.method === "unavailable" &&
  row.status === "unavailable";

export const coldRoute = (route: Route) =>
  !route.connected &&
  !route.healthy &&
  route.observedAt === 0 &&
  (route.billing === "metered" ||
    (route.windows.length === 0 && route.quotaScope === undefined));

const validTime = (
  row: Capability,
  at: number,
  routes: readonly Route[],
  checked: boolean
) => {
  if (row.observedAt === undefined) {
    return !checked;
  }
  if (checked && coldCapability(row)) {
    return routes.every(
      (route) =>
        row.provider !== route.provider ||
        row.account !== route.account ||
        coldRoute(route)
    );
  }
  return (
    Number.isSafeInteger(row.observedAt) &&
    row.observedAt > 0 &&
    row.observedAt <= at &&
    at - row.observedAt < DEFAULT_MAX_SAMPLE_GAP_MS
  );
};

const isUnmeasured = Schema.is(UnmeasuredProvider);

// Count each pinned slot once, even when all its models are restricted.
// Only the checked snapshot supplies per-slot timestamps.
const unmeasuredSlots = (capabilities: readonly Capability[]) => {
  const counts = new Map<typeof UnmeasuredProvider.Type, number>();
  for (const { provider, status, observedAt } of capabilities) {
    if (
      observedAt !== undefined &&
      status === "unsupported" &&
      isUnmeasured(provider)
    ) {
      counts.set(provider, (counts.get(provider) ?? 0) + 1);
    }
  }
  const [first, ...rest] = [...counts.keys()].toSorted().map((provider) => ({
    provider,
    slots: counts.get(provider) ?? 0,
  }));
  return first ? { unmeasured: [first, ...rest] as const } : {};
};

// The proxy says that this account is left out, and that has to be as young as a
// balance would have to be. It says so anew while the account's usage page is
// silent, so this notices a silent proxy, not a silent page.
const leftOut = (
  route: Route,
  capability: Capability | undefined,
  at: number,
  balanceCurrent?: (route: Route, at: number) => boolean
) => {
  const { observedAt } = capability ?? {};
  return (
    route.billing === "quota" &&
    capability?.status === paidUsage &&
    capability.hold === undefined &&
    observedAt !== undefined &&
    balanceCurrent?.({ ...route, observedAt, windows: [] }, at) !== false
  );
};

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

/** A disconnected or unreadable slot keeps its capability observation time.
 * Live callers without individual timestamps supply `capabilitiesAt`.
 * The caller bounds how old it may be, through `validAt`. */
export const capture = (
  routes: readonly Route[],
  snapshot: Snapshot,
  capabilities: readonly Capability[],
  cadence?: Cadence,
  validAt?: (at: number) => boolean,
  capabilitiesAt?: number,
  balanceCurrent?: (route: Route, at: number) => boolean
) =>
  Effect.gen(function* recordMinute() {
    const names = yield* aliases;
    const at = yield* Clock.currentTimeMillis;
    // An alias lookup can outlast the evidence. Decide at the timestamp
    // being stored, before either kind of reading reaches the database.
    if (
      (validAt !== undefined && !validAt(at)) ||
      capabilities.some(
        (row) => !validTime(row, at, routes, balanceCurrent !== undefined)
      ) ||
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
    // All models of a slot share its capability and quota evidence.
    const stale = new Set(
      routes.flatMap((route) =>
        balanceCurrent?.(route, at) === false ? [route.account] : []
      )
    );
    const available = routes.flatMap<
      Route & {
        unavailable: boolean;
        hold?: Capability["hold"] | { readonly kind: typeof paidUsage };
        unavailableReason?: Capability["unavailableReason"];
      }
    >((route) => {
      if (route.restriction !== null || route.inactive === true) {
        return [];
      }
      const state = observation(route, capabilities);
      if (state === undefined) {
        return [];
      }
      if (state === "connected" && !stale.has(route.account)) {
        return [
          {
            ...route,
            unavailable: false,
            hold: undefined,
            unavailableReason: undefined,
          },
        ];
      }
      const capability = capabilities.find(
        (row) =>
          row.account === route.account && row.provider === route.provider
      );
      const hold = leftOut(route, capability, at, balanceCurrent)
        ? { kind: paidUsage }
        : capability?.hold;
      return [
        {
          ...route,
          connected:
            state === "connected" ||
            (capability?.observedAt !== undefined &&
              capability.status === "unknown_quota" &&
              route.connected),
          healthy: false,
          observedAt: capability?.observedAt ?? stateAt,
          windows: [],
          unavailable: !hold && state !== "disconnected",
          hold,
          unavailableReason: capability?.unavailableReason,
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
    const limit = modelLimit(available);
    if (limit) {
      return yield* refuseCapture(limit);
    }
    const payload = yield* serialize({
      at,
      ...timing(cadence),
      ...unmeasuredSlots(capabilities),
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
              ...counterName(route.provider, w.bucket),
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
        if (route.hold) {
          return { ...reading, hold: route.hold };
        }
        return route.unavailable
          ? {
              ...reading,
              unavailable: true as const,
              ...(route.unavailableReason && {
                unavailableReason: route.unavailableReason,
              }),
            }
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
    const layouts: LayoutCache = new Map();
    return yield* Effect.try({
      try: () => rows.map((row) => verifyReading(names, row, layouts)),
      catch: invalidCapture,
    });
  });

export const expire = (before: number) =>
  Effect.gen(function* expireBefore() {
    const sql = yield* SqlClient.SqlClient;
    yield* aliases;
    yield* sql`DELETE FROM watch_readings WHERE at_ms < ${before}`;
  });
