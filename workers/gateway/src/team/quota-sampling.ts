import { Clock, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { CurrentInvocation } from "iii-effect";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import type { Route } from "pool-routing";
import { validUndatedLimits } from "pool-routing/claude-windows";
import {
  capture,
  captureUnavailable,
  DEFAULT_MAX_SAMPLE_GAP_MS,
  keepsBalances,
  coldCapability,
  coldRoute,
} from "watch/collector";

import type { Capability } from "../proxy/client.ts";
import type { Router, RoutingError } from "../routing/router.ts";

// Independently established by the trusted host, before filtering. Neither
// the proxy's slot list nor the router's omissions prove model coverage.
export interface ExpectedQuotaSlot {
  readonly provider: string;
  readonly account: string;
  readonly method: "service" | "loopback" | "inactive" | "unsupported";
  // The checked host binds every measured slot. Bucket IDs alone cannot
  // identify the project or say whether a subscription balance is shared.
  readonly binding?:
    | { readonly billing: "metered"; readonly quotaScope: string }
    | { readonly billing: "quota"; readonly shared: boolean };
  readonly models: readonly {
    readonly model: string;
    readonly billing: Route["billing"];
    readonly eligible: boolean;
    readonly buckets: readonly string[];
  }[];
}

type SampledCapability = Capability & { readonly observedAt?: number };
interface Inputs {
  readonly requireCapabilityTimes?: boolean;
  readonly balanceCurrent?: (route: Route, at: number) => boolean;
  readonly validAt?: (at: number) => boolean;
  readonly expected: Effect.Effect<
    readonly ExpectedQuotaSlot[] | undefined,
    unknown
  >;
  readonly inventory: Effect.Effect<readonly Route[], unknown>;
  readonly capabilities: Effect.Effect<readonly SampledCapability[], unknown>;
}

interface Source extends Inputs {
  readonly router: Pick<Router, "verifyInventory" | "enabled" | "snapshot">;
}

export interface CheckedSource extends Inputs {
  readonly begin: Effect.Effect<void, RoutingError, SqlClient.SqlClient>;
  readonly checked: (
    routes: readonly Route[],
    capabilities: readonly Capability[]
  ) => ReturnType<Router["quotaView"]>;
}

const exact = <A, B>(
  expected: readonly A[],
  actual: readonly B[],
  key: (item: A) => string,
  actualKey: (item: B) => string,
  matches: (want: A, got: B) => boolean
) => {
  const pending = new Map(expected.map((item) => [key(item), item]));
  if (
    !pending.size ||
    pending.size !== expected.length ||
    pending.size !== actual.length
  ) {
    return false;
  }
  const matched = actual.every((item) => {
    const id = actualKey(item);
    const want = pending.get(id);
    return (
      id.trim() !== "" &&
      want !== undefined &&
      pending.delete(id) &&
      matches(want, item)
    );
  });
  // A sparse read can have the right length while every skips missing rows.
  return matched && pending.size === 0;
};

const slotMatches = (slot: ExpectedQuotaSlot, row: Capability) => {
  if (slot.provider !== row.provider) {
    return false;
  }
  if (slot.method === "inactive") {
    return row.status === "inactive" && row.method === "unavailable";
  }
  if (slot.method === "unsupported" || row.status === "unsupported") {
    return (
      slot.method === "unsupported" &&
      row.status === "unsupported" &&
      row.method === "unavailable"
    );
  }
  if (row.status === "unavailable") {
    return row.method === "unavailable";
  }
  return row.status !== "inactive" && row.method === slot.method;
};

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

// Check raw balances before reservation arithmetic can clamp them to zero.
// Invalid observations must take the failed-read path before Watch encodes
// the reading. Check every supplied window, even on a disabled model.
const matchesBinding = (
  binding: NonNullable<ExpectedQuotaSlot["binding"]>,
  route: Route
) =>
  route.billing === binding.billing &&
  (binding.billing !== "metered" || route.quotaScope === binding.quotaScope) &&
  validUndatedLimits(route) &&
  positive(route.maxStreams) &&
  count(route.observedAt) &&
  route.windows.every(
    (w) =>
      (binding.billing !== "quota" || w.shared === binding.shared) &&
      positive(w.limit) &&
      count(w.remaining) &&
      w.remaining <= w.limit &&
      positive(w.periodMs) &&
      count(w.observedAt) &&
      (w.resetAt === null || count(w.resetAt)) &&
      (w.timeZone === undefined ||
        (w.timeZone.length > 0 && w.timeZone.length <= 128))
  );

export const inertRoute = (route: Route) =>
  route.billing === "quota" &&
  !route.connected &&
  !route.healthy &&
  route.windows.length === 0 &&
  route.quotaScope === undefined;

/** The declared limits a reading has to show. A seat without a week for all
 * models is declared with one all the same: the release before this one knows
 * no other kind, and the seat can get a week any day. Only the proxy's proof
 * in this very reading excuses it. */
export const requiredBuckets = (
  declared: readonly string[],
  { noWeek, provider }: Pick<Route, "noWeek" | "provider">
) =>
  provider === "claude" && noWeek === true
    ? declared.filter((bucket) => !bucket.endsWith("-seven_day"))
    : declared;

type Model = ExpectedQuotaSlot["models"][number];
const modelMatches =
  (
    row: SampledCapability,
    enabled: ReadonlySet<Route>,
    binding: ExpectedQuotaSlot["binding"]
  ) =>
  (want: Model, route: Route) => {
    if (
      route.provider !== row.provider ||
      route.billing !== want.billing ||
      (binding !== undefined && !matchesBinding(binding, route)) ||
      (route.inactive === true) !== (row.status === "inactive") ||
      enabled.has(route) !== want.eligible
    ) {
      return false;
    }
    if (coldCapability(row)) {
      return coldRoute(route);
    }
    if (row.status === "unsupported") {
      return inertRoute(route);
    }
    if (!want.eligible) {
      return true;
    }
    if (row.status === "inactive") {
      return false;
    }
    // Watch removes all balances from disconnected or unreadable slots.
    return (
      !keepsBalances(row.status) ||
      (route.connected &&
        exact(
          requiredBuckets(want.buckets, route),
          route.windows,
          (id) => id,
          (w) => w.bucket,
          () => true
        ))
    );
  };

export const completeInventory = (
  expected: readonly ExpectedQuotaSlot[],
  routes: readonly Route[],
  capabilities: readonly SampledCapability[],
  enabled: readonly Route[]
) => {
  const accounts = Map.groupBy(routes, (route) => route.account);
  const selected = new Set(enabled);
  return (
    selected.size > 0 &&
    selected.size === enabled.length &&
    enabled.every(
      (route) =>
        routes.includes(route) &&
        route.restriction === null &&
        route.inactive !== true
    ) &&
    accounts.size === expected.length &&
    exact(
      expected,
      capabilities,
      (slot) => slot.account,
      (row) => row.account,
      (slot, row) =>
        slotMatches(slot, row) &&
        exact(
          slot.models,
          accounts.get(slot.account) ?? [],
          (model) => model.model,
          (route) => route.model,
          modelMatches(row, selected, slot.binding)
        )
    )
  );
};

const incomplete = { _tag: "IncompleteInventory" } as const;

// A slow transaction must not make old capability evidence look current.
export const capabilityAgeMs = DEFAULT_MAX_SAMPLE_GAP_MS;
export const capabilitiesCurrent = (readAt: number, at: number) =>
  readAt <= at && at - readAt < capabilityAgeMs;

const read = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    privateSql,
    Effect.mapError(() => incomplete)
  );

class CaptureUnconfirmed extends Schema.TaggedError<CaptureUnconfirmed>()(
  "CaptureUnconfirmed",
  {}
) {}

/** One private observation. Supply the router for this generation, a complete
 * unfiltered inventory and independent expectations, or withhold the reading.
 * A recorded failure says nothing about service health. Never retry a write. */
export const sampleQuota = (
  token: Generation,
  source: Source | CheckedSource,
  cadence: "regular" | "extra"
) =>
  Effect.gen(function* sample() {
    const sql = yield* SqlClient.SqlClient;
    if (
      sql.driver !== "pg" ||
      token.pool !== process.env.POOL_NAME ||
      (yield* CurrentInvocation) !== undefined ||
      Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ) {
      return yield* new CaptureUnconfirmed();
    }
    const checked = "checked" in source;
    yield* checked
      ? sql.withTransaction(Effect.andThen(source.begin, check(token)))
      : check(token);
    // Never wait on the proxy with a generation lock held.
    const expected = yield* read(source.expected);
    if (expected === undefined || expected.length === 0) {
      return yield* Effect.fail(incomplete);
    }
    // Taken before both reads, so the age of either is never understated.
    const readAt = yield* Clock.currentTimeMillis;
    const routes = yield* read(source.inventory);
    const capabilities = yield* read(source.capabilities);
    const { validAt } = source;
    const current = (at: number) =>
      capabilitiesCurrent(readAt, at) &&
      (source.requireCapabilityTimes !== true ||
        capabilities.every(
          (row) =>
            coldCapability(row) ||
            (row.observedAt !== undefined &&
              row.observedAt > 0 &&
              capabilitiesCurrent(row.observedAt, at))
        )) &&
      (validAt?.(at) ?? true);
    yield* sql.withTransaction(
      Effect.gen(function* record() {
        // Separate router reads need a stable snapshot. The checked view
        // reads one row and can follow a concurrent lease renewal instead.
        yield* checked
          ? source.begin
          : sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
        yield* check(token);
        const { enabled, snapshot } = yield* read(
          Effect.gen(function* inventory() {
            const complete = (selected: readonly Route[]) =>
              completeInventory(expected, routes, capabilities, selected);
            if (checked) {
              const view = yield* source.checked(routes, capabilities);
              return complete(view.enabled)
                ? view
                : yield* Effect.fail(incomplete);
            }
            const { router } = source;
            yield* router.verifyInventory(routes);
            const selected = yield* router.enabled(routes);
            if (!complete(selected)) {
              return yield* Effect.fail(incomplete);
            }
            return { enabled: selected, snapshot: yield* router.snapshot };
          })
        );
        yield* capture(
          enabled,
          snapshot,
          capabilities,
          cadence,
          current,
          readAt,
          source.balanceCurrent
        );
        yield* check(token);
      })
    );
  }).pipe(
    privateSql,
    // Only a failed read can take this path, after any read transaction
    // rolled back. A failed insert, final fence or commit is terminal.
    Effect.catchTag("IncompleteInventory", () =>
      captureUnavailable(token, cadence)
    ),
    Effect.mapError(() => new CaptureUnconfirmed())
  );
