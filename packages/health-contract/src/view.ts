// Safe to import into a page. These schemas carry no engine function identifiers.
import * as Schema from "effect/Schema";

// These slots have no quota source. Keep them separate from measured
// providers so no caller needs to interpret zero as missing evidence.
export const UnmeasuredProvider = Schema.Literals([
  "google-ultra",
  "meta",
  "xai",
]);
export const Unmeasured = Schema.NonEmptyArray(
  Schema.Struct({
    provider: UnmeasuredProvider,
    slots: Schema.Int.check(Schema.isGreaterThan(0)),
  })
).check(Schema.isMaxLength(3));

const time = Schema.NullOr(Schema.Int);
const inventory = {
  healthy: Schema.Int,
  paid: Schema.Int,
  provider: Schema.String,
};

export const Incident = Schema.Struct({
  kind: Schema.String,
  openedAt: Schema.Int,
  provider: Schema.String,
  severity: Schema.Literals(["warning", "critical"]),
  updatedAt: Schema.Int,
});

const IncidentView = Schema.Struct({
  kind: Schema.Literals(["readings", "disconnected", "heartbeat"]),
  openedAt: Schema.Null,
  provider: Schema.String,
  severity: Incident.fields.severity,
  updatedAt: Schema.Null,
});

const ProviderView = Schema.Struct({
  ...inventory,
  level: Schema.Literals(["ok", "tight", "exhausted", "unknown"]),
  nextResetAt: time,
  deficit: Schema.Null,
  exactAt: Schema.Null,
  exhaustionAt: Schema.Null,
  unit: Schema.Null,
  // An administrator took one or more of its accounts out on purpose. No
  // account and no count: only that it happened, at provider granularity.
  adminDisconnected: Schema.optionalKey(Schema.Literal(true)),
});

/**
 * Publish the capture quarter, provider, connected and paid account
 * counts, coarse level, calendar reset quarter and independent health
 * incidents with null times. The forecast fields deficit, exactAt,
 * exhaustionAt and unit are always null. A frozen reading combined
 * with a day total can reveal one person’s draw.
 */
export const StatusView = Schema.Struct({
  asOf: time,
  incidents: Schema.Array(IncidentView),
  providers: Schema.Array(ProviderView),
  unmeasured: Schema.optionalKey(Unmeasured),
});
