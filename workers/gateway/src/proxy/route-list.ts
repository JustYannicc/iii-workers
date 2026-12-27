// The proxy sends every account in one list. What a provider's answer decides
// can be unusable for one account. What the operator configured cannot.
import { Schema } from "effect";
import { consistentBuckets } from "pool-routing";
import type { Route } from "pool-routing";
import { validUndatedLimits } from "pool-routing/claude-windows";

const configured = {
  account: Schema.String,
  aliases: Schema.Array(Schema.String),
  billing: Schema.Literals(["quota", "metered"]),
  inactive: Schema.optionalKey(Schema.Boolean),
  maxStreams: Schema.Int,
  model: Schema.String,
  provider: Schema.String,
  quotaScope: Schema.optionalKey(Schema.String),
  restriction: Schema.NullOr(
    Schema.Struct({
      organization: Schema.String,
      workspace: Schema.String,
      project: Schema.String,
      product: Schema.String,
      group: Schema.String,
      expiresAt: Schema.Int,
    })
  ),
};

const row = Schema.Struct({
  ...configured,
  connected: Schema.Boolean,
  healthy: Schema.Boolean,
  noSession: Schema.optionalKey(Schema.Literal(true)),
  noWeek: Schema.optionalKey(Schema.Literal(true)),
  observedAt: Schema.Int,
  windows: Schema.Array(
    Schema.Struct({
      bucket: Schema.String,
      cadence: Schema.optionalKey(
        Schema.Literals(["fixed", "calendar_day", "calendar_month"])
      ),
      unit: Schema.Literals(["tokens", "requests", "micros", "basis_points"]),
      kind: Schema.Literals(["rate", "spend", "quota"]),
      limit: Schema.Int,
      observedAt: Schema.Int,
      periodMs: Schema.Int,
      timeZone: Schema.optionalKey(Schema.String),
      remaining: Schema.Int,
      resetAt: Schema.NullOr(Schema.Int),
      shared: Schema.Boolean,
    })
  ),
});

// One balance out of range would otherwise cost the whole pool its capture.
const inRange = ({ windows }: Pick<Route, "windows">) =>
  windows.every(
    (w) =>
      w.limit > 0 &&
      w.remaining >= 0 &&
      w.remaining <= w.limit &&
      w.periodMs > 0 &&
      w.observedAt >= 0
  );

const usable = row.check(
  Schema.makeFilter((route) => inRange(route) && validUndatedLimits(route))
);

/** Every row usable, or none of the list. */
export const strictRoutes = Schema.Array(usable);

const isUsable = Schema.is(usable);
const isReadable = Schema.is(row);
const configuredRow = Schema.Struct({
  ...configured,
  connected: Schema.optionalKey(Schema.Json),
  windows: Schema.optionalKey(Schema.Json),
});
type Configured = typeof configuredRow.Type;
const isConfigured = Schema.is(Schema.Array(configuredRow));
const isShareable = Schema.is(
  Schema.NonEmptyArray(
    Schema.Struct({ bucket: Schema.String, shared: Schema.Boolean })
  )
);

export interface RouteList {
  readonly routes: readonly Route[];
  /** Accounts left without a reading, with the provider of each. */
  readonly refused: ReadonlyMap<string, string>;
}

const key = (provider: string, bucket: string) =>
  JSON.stringify([provider, bucket]);

// Keys on one subscription share its balance. When the refused row cannot
// say which one it was, no shared balance of that provider is confirmed.
const sharesWith = (refused: readonly Configured[]) => {
  const unnamed = new Set<string>();
  const buckets = new Set<string>();
  for (const { provider, windows } of refused) {
    if (isShareable(windows)) {
      for (const w of windows) {
        buckets.add(key(provider, w.bucket));
      }
    } else {
      unnamed.add(provider);
    }
  }
  return ({ provider, windows }: Configured) =>
    isShareable(windows) &&
    windows.some(
      (w) =>
        (w.shared && unnamed.has(provider)) ||
        buckets.has(key(provider, w.bucket))
    );
};

// What the proxy itself sends for an account whose balance it cannot read.
// Copy the configured fields only, so no value of the refused row survives.
const withoutReading = (r: Configured): Route => ({
  account: r.account,
  aliases: r.aliases,
  billing: r.billing,
  ...(r.inactive !== undefined && { inactive: r.inactive }),
  maxStreams: r.maxStreams,
  model: r.model,
  provider: r.provider,
  ...(r.quotaScope !== undefined && { quotaScope: r.quotaScope }),
  restriction: r.restriction,
  connected: r.connected === true,
  healthy: false,
  observedAt: 0,
  windows: [],
});

/** Take the reading from an account with an unusable row, in all its models,
 * and keep the others. Undefined refuses the whole list: it is no list, a row
 * does not say what was configured, rows of that provider contradict each
 * other, or not one row is usable. */
export const readRoutes = (value: Schema.Json): RouteList | undefined => {
  if (!isConfigured(value)) {
    return;
  }
  const routes = value.filter((r) => isUsable(r));
  const bad = value.filter((r) => !isUsable(r));
  if (bad.length === 0) {
    return { routes, refused: new Map() };
  }
  const providers = new Set(bad.map((r) => r.provider));
  const comparable = value
    .filter((r) => isReadable(r))
    .filter((r) => providers.has(r.provider));
  if (routes.length === 0 || !consistentBuckets(comparable)) {
    return;
  }
  const shares = sharesWith(bad);
  const refused = new Map(
    [...bad, ...value.filter(shares)].map((r) => [r.account, r.provider])
  );
  return {
    routes: value.map((r) =>
      isUsable(r) && !refused.has(r.account) ? r : withoutReading(r)
    ),
    refused,
  };
};
