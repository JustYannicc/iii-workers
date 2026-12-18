import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { enqueue, initialize as initializeOutbox } from "./outbox.ts";

const REPEAT_AFTER_MS = 6 * 60 * 60 * 1000;
const WARNING_OBSERVATIONS = 2;
const HEALTHY_OBSERVATIONS = 3;
const MAX_DETAILS = 1200;

export interface Signal {
  readonly provider: string;
  readonly kind: string;
  /** Stable provider-side window or category key. It must not contain account or user identifiers. */
  readonly key?: string;
  readonly severity: "warning" | "critical";
  readonly details: string;
  /** Unknown samples pause warning streaks and recovery until observations resume. */
  readonly state?: "active" | "unknown";
}

export interface OpenIncident {
  readonly provider: string;
  readonly kind: string;
  readonly severity: "warning" | "critical";
  readonly openedAt: number;
  readonly updatedAt: number;
}

interface IncidentRecord {
  readonly incident_id: string;
  readonly provider: string;
  readonly kind: string;
  readonly signal_key: string;
  readonly state: "open" | "closed";
  readonly severity: "warning" | "critical";
  readonly details: string;
  readonly opened_at: number;
  readonly updated_at: number;
  readonly last_notified_at: number;
  readonly healthy_samples: number;
  readonly revision: number;
  readonly thread_ts: string | null;
}

const IncidentRow = Schema.Struct({
  details: Schema.String,
  healthy_samples: Schema.Int,
  incident_id: Schema.String,
  kind: Schema.String,
  last_notified_at: Schema.Int,
  opened_at: Schema.Int,
  provider: Schema.String,
  revision: Schema.Int,
  severity: Schema.Literals(["warning", "critical"]),
  signal_key: Schema.String,
  state: Schema.Literals(["open", "closed"]),
  thread_ts: Schema.NullOr(Schema.String),
  updated_at: Schema.Int,
});

const SignalState = Schema.Struct({
  active_streak: Schema.Int,
  last_at: Schema.Int,
  kind: Schema.String,
  provider: Schema.String,
  signal_key: Schema.String,
});

const decodeRows = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownEffect(Schema.Array(schema));

const rows = <A, I>(
  statement: Effect.Effect<readonly unknown[], SqlError.SqlError>,
  schema: Schema.Codec<A, I>
) => statement.pipe(Effect.flatMap(decodeRows(schema)));

const signalKey = (signal: Signal) =>
  `${signal.provider}\u0000${signal.kind}\u0000${signal.key ?? ""}`;

const boundedText = (text: string) =>
  // oxlint-disable-next-line no-control-regex -- Strip control bytes before persisting operator text.
  text.replaceAll(/[\u0000-\u001F\u007F]/gu, " ").slice(0, MAX_DETAILS);

const safeToken = (value: string, label: string) => {
  if (!/^[a-zA-Z0-9._:-]{1,96}$/u.test(value)) {
    throw new TypeError(`Invalid ${label} in Watch signal`);
  }
};

/** Creates schema and state tables. It is safe to run on each worker start. */
export const initialize = Effect.gen(function* initializeIncidents() {
  yield* initializeOutbox;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS watch_signal_state (
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    signal_key TEXT NOT NULL,
    last_at DOUBLE PRECISION NOT NULL,
    active_streak INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, kind, signal_key)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS watch_evaluation_clock (
    provider TEXT PRIMARY KEY,
    at_ms DOUBLE PRECISION NOT NULL
  )`;
});

const latestOpen = (provider: string, kind: string, key: string) =>
  Effect.gen(function* findOpenIncident() {
    const sql = yield* SqlClient.SqlClient;
    const found = yield* rows(
      sql`SELECT * FROM watch_incidents WHERE provider = ${provider}
        AND kind = ${kind} AND signal_key = ${key} AND state = 'open' LIMIT 1`,
      IncidentRow
    );
    return found[0];
  });

const saveSignalState = (signal: Signal, at: number, streak: number) => {
  const sqlEffect = Effect.gen(function* upsertSignalState() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO watch_signal_state (provider,kind,signal_key,last_at,active_streak)
      VALUES (${signal.provider},${signal.kind},${signal.key ?? ""},${at},${streak})
      ON CONFLICT (provider,kind,signal_key) DO UPDATE SET
        last_at = excluded.last_at, active_streak = excluded.active_streak`;
  });
  return sqlEffect;
};

const eventId = () => crypto.randomUUID();

const writeIncidentEvent = (input: {
  readonly incidentId: string;
  readonly revision: number;
  readonly action: "opened" | "updated" | "recovered";
  readonly provider: string;
  readonly kind: string;
  readonly severity: "warning" | "critical";
  readonly details: string;
  readonly at: number;
}) => {
  const id = eventId();
  return enqueue({
    at: input.at,
    dedupeKey: `incident:${input.incidentId}:${input.revision}`,
    deliveryId: id,
    incidentId: input.incidentId,
    kind: input.action === "recovered" ? "recovery" : "incident",
    payload: {
      action: input.action,
      details: input.details,
      eventId: id,
      incidentId: input.incidentId,
      key: "",
      kind: input.kind,
      openedAt: input.action === "opened" ? input.at : null,
      provider: input.provider,
      severity: input.severity,
      updatedAt: input.at,
    },
  });
};

const createIncident = (signal: Signal, at: number) =>
  Effect.gen(function* openIncident() {
    const sql = yield* SqlClient.SqlClient;
    const incidentId = crypto.randomUUID();
    const details = boundedText(signal.details);
    yield* sql`INSERT INTO watch_incidents
      (incident_id,provider,kind,signal_key,state,severity,details,opened_at,updated_at,last_notified_at,healthy_samples,revision)
      VALUES (${incidentId},${signal.provider},${signal.kind},${signal.key ?? ""},'open',${signal.severity},${details},${at},${at},${at},0,1)`;
    yield* writeIncidentEvent({
      action: "opened",
      at,
      details,
      incidentId,
      kind: signal.kind,
      provider: signal.provider,
      revision: 1,
      severity: signal.severity,
    });
  });

const updateIncident = (row: IncidentRecord, signal: Signal, at: number) =>
  Effect.gen(function* updateOpenIncident() {
    const sql = yield* SqlClient.SqlClient;
    const details = boundedText(signal.details);
    const severityChanged = row.severity !== signal.severity;
    const due = at - row.last_notified_at >= REPEAT_AFTER_MS;
    const notify = severityChanged || due;
    const revision = row.revision + (notify ? 1 : 0);
    yield* sql`UPDATE watch_incidents SET severity = ${signal.severity}, details = ${details},
      updated_at = ${at}, healthy_samples = 0, revision = ${revision},
      last_notified_at = ${notify ? at : row.last_notified_at}
      WHERE incident_id = ${row.incident_id} AND state = 'open'`;
    if (notify) {
      yield* writeIncidentEvent({
        action: "updated",
        at,
        details,
        incidentId: row.incident_id,
        kind: signal.kind,
        provider: signal.provider,
        revision,
        severity: signal.severity,
      });
    }
  });

const processActiveSignal = (signal: Signal, at: number) =>
  Effect.gen(function* recordActiveSignal() {
    const sql = yield* SqlClient.SqlClient;
    const key = signal.key ?? "";
    const prior = yield* rows(
      sql`SELECT * FROM watch_signal_state WHERE provider = ${signal.provider}
        AND kind = ${signal.kind} AND signal_key = ${key}`,
      SignalState
    );
    const [old] = prior;
    const consecutive = old !== undefined && at - old.last_at <= 120_000;
    const streak = consecutive ? old.active_streak + 1 : 1;
    yield* saveSignalState(signal, at, streak);
    const opened = yield* latestOpen(signal.provider, signal.kind, key);
    if (opened !== undefined) {
      yield* updateIncident(opened, signal, at);
    } else if (
      signal.severity === "critical" ||
      streak >= WARNING_OBSERVATIONS
    ) {
      yield* createIncident(signal, at);
    }
  });

const recordHealthyMinute = (
  provider: string,
  at: number,
  activeSignals: readonly Signal[],
  paused: ReadonlySet<string>,
  connected: ReadonlySet<string> | undefined
) =>
  Effect.gen(function* recordKnownHealth() {
    const sql = yield* SqlClient.SqlClient;
    const knownKeys = new Set(
      activeSignals.map((signal) => `${signal.kind}\u0000${signal.key ?? ""}`)
    );
    const tracked = yield* rows(
      sql`SELECT * FROM watch_signal_state WHERE provider = ${provider}`,
      SignalState
    );
    for (const state of tracked) {
      if (
        paused.has(state.kind) ||
        knownKeys.has(`${state.kind}\u0000${state.signal_key}`)
      ) {
        continue;
      }
      yield* sql`UPDATE watch_signal_state SET last_at = ${at}, active_streak = 0
        WHERE provider = ${provider} AND kind = ${state.kind} AND signal_key = ${state.signal_key}`;
    }
    const open = yield* rows(
      sql`SELECT * FROM watch_incidents WHERE provider = ${provider} AND state = 'open'`,
      IncidentRow
    );
    for (const incident of open) {
      if (
        (incident.kind === "disconnected" &&
          connected !== undefined &&
          !connected.has(incident.signal_key)) ||
        paused.has(incident.kind) ||
        knownKeys.has(`${incident.kind}\u0000${incident.signal_key}`)
      ) {
        continue;
      }
      const healthy = incident.healthy_samples + 1;
      const closes = healthy >= HEALTHY_OBSERVATIONS;
      const revision = incident.revision + (closes ? 1 : 0);
      yield* sql`UPDATE watch_incidents SET healthy_samples = ${healthy}, updated_at = ${at},
        state = ${closes ? "closed" : "open"}, revision = ${revision},
        last_notified_at = ${closes ? at : incident.last_notified_at}
        WHERE incident_id = ${incident.incident_id} AND state = 'open'`;
      if (!closes) {
        continue;
      }
      yield* writeIncidentEvent({
        action: "recovered",
        at,
        // A legacy alarm can include a sample time or a private estimate.
        // The recovery heading already identifies the condition.
        details:
          incident.kind === "heartbeat"
            ? "Provider inventory is reporting again."
            : "",
        incidentId: incident.incident_id,
        kind: incident.kind,
        provider: incident.provider,
        revision,
        severity: incident.severity,
      });
    }
  });

const processProvider = (
  provider: string,
  at: number,
  signals: readonly Signal[],
  unknown: boolean,
  paused: ReadonlySet<string>,
  connected: ReadonlySet<string> | undefined
) =>
  Effect.gen(function* processProviderSample() {
    const sql = yield* SqlClient.SqlClient;
    const advanced = yield* rows(
      sql`INSERT INTO watch_evaluation_clock (provider,at_ms) VALUES (${provider},${at})
        ON CONFLICT (provider) DO UPDATE SET at_ms = excluded.at_ms
        WHERE excluded.at_ms > watch_evaluation_clock.at_ms RETURNING at_ms`,
      Schema.Struct({ at_ms: Schema.Int })
    );
    if (advanced.length === 0) {
      return;
    }
    for (const signal of signals) {
      yield* processActiveSignal(signal, at);
    }
    if (unknown) {
      return;
    }
    yield* recordHealthyMinute(provider, at, signals, paused, connected);
  });

/**
 * Records one minute of current signals. The owner must call this in the same fenced transaction
 * as the runtime-generation check. Replaying a timestamp is a no-op. A missing signal counts as
 * healthy only if that provider had a known reading; unknown markers pause shortfalls and
 * recovery. Warning signals need two consecutive observations; critical signals open at once.
 */
export const evaluate = (input: {
  readonly at: number;
  /** Providers with a current inventory reading, including those with no active incident. */
  readonly observedProviders: readonly string[];
  readonly signals: readonly Signal[];
  /** Missing evidence for one kind must not hide unrelated recoveries. */
  /** When observing inventory, only confirmed connections can clear a disconnect. */
  readonly connected?: ReadonlySet<string>;
  readonly paused?: ReadonlyMap<string, ReadonlySet<string>>;
}) =>
  Effect.gen(function* evaluateSignals() {
    const unique = new Map<string, Signal>();
    const unknownProviders = new Set<string>();
    for (const signal of input.signals) {
      safeToken(signal.provider, "provider");
      safeToken(signal.kind, "kind");
      if (signal.key !== undefined) {
        safeToken(signal.key, "signal key");
      }
      if ((signal.state ?? "active") === "unknown") {
        unknownProviders.add(signal.provider);
      } else {
        unique.set(signalKey(signal), signal);
      }
    }
    for (const provider of input.observedProviders) {
      safeToken(provider, "observed provider");
    }
    const providers = new Set([
      ...[...unique.values()].map((signal) => signal.provider),
      ...unknownProviders,
      ...input.observedProviders,
    ]);
    for (const provider of providers) {
      const signals = [...unique.values()].filter(
        (signal) => signal.provider === provider
      );
      yield* processProvider(
        provider,
        input.at,
        signals,
        // A timer can raise an alarm for a provider we did not observe.
        // It gives no evidence of recovery for that provider.
        unknownProviders.has(provider) ||
          !input.observedProviders.includes(provider),
        input.paused?.get(provider) ?? new Set<string>(),
        input.connected
      );
    }
    return yield* openIncidents;
  });

/** Reads only report-safe incident fields. Diagnostic details and account-level data stay private. */
export const openIncidents = Effect.gen(function* listOpenIncidents() {
  const sql = yield* SqlClient.SqlClient;
  const found = yield* rows(
    sql`SELECT provider,kind,severity,opened_at,updated_at FROM watch_incidents
      WHERE state = 'open' ORDER BY opened_at,provider,kind`,
    Schema.Struct({
      kind: Schema.String,
      opened_at: Schema.Int,
      provider: Schema.String,
      severity: Schema.Literals(["warning", "critical"]),
      updated_at: Schema.Int,
    })
  );
  return found.map((row) => ({
    kind: row.kind,
    openedAt: row.opened_at,
    provider: row.provider,
    severity: row.severity,
    updatedAt: row.updated_at,
  }));
});
