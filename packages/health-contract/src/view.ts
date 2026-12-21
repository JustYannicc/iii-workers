// Safe to import into a page. These schemas carry no engine function identifiers.
import * as Schema from "effect/Schema";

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
});
