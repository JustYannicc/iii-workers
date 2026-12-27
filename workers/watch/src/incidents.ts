import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import {
  projectNotice,
  Publishing,
  sealSummary,
  waitingForReceipt,
} from "./notice.ts";
import { enqueue, initialize as initializeOutbox } from "./outbox.ts";
import { paidUsage } from "./readings.ts";

const REPEAT_AFTER_MS = 6 * 60 * 60 * 1000;
const REPAIR_MS = 24 * 60 * 60 * 1000;
const WARNING_OBSERVATIONS = 2;
const HEALTHY_OBSERVATIONS = 3;
const MAX_DETAILS = 1200;

export interface Signal {
  readonly occurrence?: string;
  readonly provider: string;
  readonly kind: string;
  /** Stable provider-side window or category key. It must not contain account or user identifiers. */
  readonly key?: string;
  readonly severity: "warning" | "critical";
  readonly details: string;
  /** Unknown samples pause warning streaks and recovery until observations resume. */
  readonly state?: "active" | "unknown";
  /** How many minutes in a row open it, instead of two. */
  readonly observations?: number;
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

/** The key of what concerns a whole provider: that none of its accounts serves. */
export const servedKey = (provider: string) => `provider:${provider}`;

// Only a connection seen again ends these. Each belongs to one account, or to
// a provider without any that serves.
const needsConnection = (kind: string) =>
  kind === "disconnected" || kind === paidUsage;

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
        AND kind = ${kind} AND signal_key = ${key} AND state = 'open' LIMIT 1
        ${(yield* Publishing) ? sql`FOR UPDATE` : sql``}`,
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

// A reserved clock keeps quota readings from clearing a seal warning,
// including after rollback to a monitor that predates this check.
const sealClock = "/usage_seals";
const incidentProvider = (provider: string) =>
  provider === sealClock ? "pool" : provider;

const eventId = () => crypto.randomUUID();

// The outbox survives takeover. Keep the occurrence only in its private
// unique key, never in the incident text or receiver payload.
const renewalKey = (alias: string, publish: boolean) =>
  `${publish ? "notice:" : ""}renewal:${alias}`;
const hasRenewal = (id: string) =>
  Effect.gen(function* priorRenewal() {
    const sql = yield* SqlClient.SqlClient;
    const matches =
      yield* sql`SELECT 1 FROM watch_outbox WHERE incident_id=${id}
        AND (dedupe_key LIKE 'notice:renewal:%' OR dedupe_key LIKE 'renewal:%') LIMIT 1`;
    return matches.length > 0;
  });

const hasNotice = ({ incident_id: id }: IncidentRecord) =>
  Effect.gen(function* priorNotice() {
    const sql = yield* SqlClient.SqlClient;
    const matches =
      yield* sql`SELECT 1 FROM watch_outbox WHERE incident_id=${id}
        AND dedupe_key LIKE 'notice:%' LIMIT 1`;
    return matches.length > 0;
  });

const writeIncidentEvent = (input: {
  readonly occurrence?: string | undefined;
  readonly incidentId: string;
  readonly revision: number;
  readonly action: "opened" | "updated" | "recovered";
  readonly provider: string;
  readonly kind: string;
  readonly severity: "warning" | "critical";
  readonly details: string;
  readonly at: number;
}) =>
  Effect.gen(function* queueRevision() {
    const id = eventId();
    const provider = incidentProvider(input.provider);
    const notice = yield* projectNotice({ ...input, provider });
    return yield* enqueue({
      at: input.at,
      dedupeKey:
        input.occurrence === undefined
          ? `${notice ? "notice:" : ""}incident:${input.incidentId}:${input.revision}`
          : renewalKey(input.occurrence, !!notice),
      deliveryId: id,
      incidentId: input.incidentId,
      kind: input.action === "recovered" ? "recovery" : "incident",
      payload: notice ?? {
        action: input.action,
        details: input.details,
        eventId: id,
        incidentId: input.incidentId,
        key: "",
        kind: input.kind,
        openedAt: input.action === "opened" ? input.at : null,
        provider,
        severity: input.severity,
        updatedAt: input.at,
      },
    });
  });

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
      occurrence: signal.occurrence,
      at,
      details,
      incidentId,
      kind: signal.kind,
      provider: signal.provider,
      revision: 1,
      severity: signal.severity,
    });
  });

const shouldNotify = (row: IncidentRecord, signal: Signal, at: number) =>
  Effect.gen(function* notificationDue() {
    // It can last for weeks and changes nothing meanwhile. Said once, and
    // later only if nobody could be told when it began.
    if (signal.kind === paidUsage) {
      return (yield* Publishing) !== null && !(yield* hasNotice(row));
    }
    if (signal.occurrence !== undefined) {
      const sql = yield* SqlClient.SqlClient;
      const key = renewalKey(signal.occurrence, (yield* Publishing) !== null);
      const prior =
        yield* sql`SELECT 1 FROM watch_outbox WHERE dedupe_key=${key}`;
      return prior.length === 0;
    }
    const due = at - row.last_notified_at >= REPEAT_AFTER_MS;
    // Only what got worse is said at once. The next reminder says the rest.
    const worse = row.severity === "warning" && signal.severity === "critical";
    if (!worse && (!due || (yield* waitingForReceipt(row.incident_id)))) {
      return false;
    }
    // A reconciled but still empty slot must not resume ordinary reminders.
    return row.kind !== "disconnected" || !(yield* hasRenewal(row.incident_id));
  });

const updateIncident = (row: IncidentRecord, signal: Signal, at: number) =>
  Effect.gen(function* updateOpenIncident() {
    const sql = yield* SqlClient.SqlClient;
    const details = boundedText(signal.details);
    const notify = yield* shouldNotify(row, signal, at);
    const revision = row.revision + (notify ? 1 : 0);
    const severity =
      notify || signal.severity === "critical" ? signal.severity : row.severity;
    yield* sql`UPDATE watch_incidents SET severity = ${severity}, details = ${details},
      updated_at = ${at}, healthy_samples = 0, revision = ${revision},
      last_notified_at = ${notify ? at : row.last_notified_at}
      WHERE incident_id = ${row.incident_id} AND state = 'open'`;
    if (notify) {
      yield* writeIncidentEvent({
        action: "updated",
        occurrence: signal.occurrence,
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
    // Warning streaks include signals exactly two minutes apart.
    const consecutive = old !== undefined && at - old.last_at <= 120_000;
    const streak = consecutive ? old.active_streak + 1 : 1;
    yield* saveSignalState(signal, at, streak);
    const opened = yield* latestOpen(signal.provider, signal.kind, key);
    if (opened !== undefined) {
      yield* updateIncident(opened, signal, at);
    } else if (
      signal.severity === "critical" ||
      signal.kind === "failures" ||
      streak >= (signal.observations ?? WARNING_OBSERVATIONS)
    ) {
      yield* createIncident(signal, at);
    }
  });

// A completed interval can become visible after its inventory was processed.
// Keep the provider clock available for a fresh capture in this same minute.
export const observeLateFailures = (
  at: number,
  capture: number,
  signals: readonly Signal[]
) =>
  Effect.gen(function* checkLateFailures() {
    const sql = yield* SqlClient.SqlClient;
    for (const signal of signals) {
      if (
        signal.kind !== "failures" ||
        signal.state === "unknown" ||
        signal.key !== undefined ||
        signal.severity !== "warning"
      ) {
        continue;
      }
      const { provider, kind } = signal;
      safeToken(provider, "provider");
      const current = yield* sql`SELECT 1 FROM watch_evaluation_clock
        WHERE provider='/capture' AND at_ms=${capture}
        AND EXISTS (SELECT 1 FROM watch_evaluation_clock
          WHERE provider=${provider} AND at_ms<=${at})`;
      if (!current.length) {
        continue;
      }
      const opened = yield* latestOpen(provider, kind, "");
      if (!opened) {
        yield* createIncident(signal, at);
      } else if (opened.healthy_samples > 0 && opened.updated_at <= at) {
        // A new breach breaks recovery but cannot send a reminder.
        yield* sql`UPDATE watch_incidents SET healthy_samples=0, updated_at=${at}
          WHERE incident_id=${opened.incident_id} AND state='open'`;
      }
    }
  });

const closeQuietly = (
  incident: Pick<IncidentRecord, "incident_id" | "revision">,
  at: number
) =>
  Effect.gen(function* close() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE watch_incidents SET updated_at = ${at}, state = 'closed',
      revision = ${incident.revision + 1}
      WHERE incident_id = ${incident.incident_id} AND state = 'open'`;
  });

// A disconnect that ends without news. An administrator took the account out
// on purpose, which is no recovery. But the repair of a lost renewal starts
// with that sign-out: wait a day for the new sign-in, so whoever repaired it
// hears that it worked. After that, or if the account is no longer seen, it
// ends quietly.
const quietEnd = (
  incident: IncidentRecord,
  at: number,
  known: boolean,
  withdrawn: ReadonlySet<string>,
  connected: ReadonlySet<string> | undefined,
  present: ReadonlySet<string> | undefined
) =>
  Effect.gen(function* endQuietly() {
    const {
      incident_id: id,
      kind,
      provider,
      signal_key: key,
      updated_at: last,
    } = incident;
    if (kind === paidUsage) {
      // Out of the pool, not merely unread. A day, so that a short absence
      // does not tell it all again.
      const gone = present?.has(key) === false && at - last >= REPAIR_MS;
      return withdrawn.has(key) || (gone && key !== servedKey(provider))
        ? ("close" as const)
        : undefined;
    }
    if (kind !== "disconnected") {
      return;
    }
    const out = withdrawn.has(key);
    const unseen = connected !== undefined && !connected.has(key) && !known;
    if (!out && !unseen) {
      return;
    }
    if (!(yield* hasRenewal(id))) {
      return out ? ("close" as const) : undefined;
    }
    return at - last >= REPAIR_MS ? ("close" as const) : ("keep" as const);
  });

// The last account of a provider can leave the inventory during its repair, and
// then nothing looks at that provider any more.
const closeVanished = (observed: ReadonlySet<string>, at: number) =>
  Effect.gen(function* closeUnseen() {
    const sql = yield* SqlClient.SqlClient;
    const open = yield* rows(
      sql`SELECT * FROM watch_incidents
        WHERE kind IN ('disconnected',${paidUsage}) AND state = 'open' AND updated_at <= ${at - REPAIR_MS}`,
      IncidentRow
    );
    for (const incident of open) {
      if (
        !observed.has(incident.provider) &&
        (incident.kind === paidUsage ||
          (yield* hasRenewal(incident.incident_id)))
      ) {
        yield* closeQuietly(incident, at);
      }
    }
  });

const recordHealthyMinute = (
  provider: string,
  at: number,
  activeSignals: readonly Signal[],
  paused: ReadonlySet<string>,
  connected: ReadonlySet<string> | undefined,
  withdrawn: ReadonlySet<string>,
  present: ReadonlySet<string> | undefined,
  held: ReadonlySet<string>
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
      const known = knownKeys.has(
        `${incident.kind}\u0000${incident.signal_key}`
      );
      const end = yield* quietEnd(
        incident,
        at,
        known,
        withdrawn,
        connected,
        present
      );
      if (end === "close") {
        yield* closeQuietly(incident, at);
      }
      if (end !== undefined) {
        continue;
      }
      if (
        (needsConnection(incident.kind) &&
          connected !== undefined &&
          !connected.has(incident.signal_key)) ||
        paused.has(incident.kind) ||
        known
      ) {
        continue;
      }
      if (held.has(incident.kind)) {
        yield* sql`UPDATE watch_incidents SET healthy_samples = 0, updated_at = ${at}
          WHERE incident_id = ${incident.incident_id} AND state = 'open'`;
        continue;
      }
      const healthy = incident.healthy_samples + 1;
      const closes = healthy >= HEALTHY_OBSERVATIONS;
      const revision = incident.revision + (closes ? 1 : 0);
      // A receipt may have committed since the read. Preserve its clock.
      yield* sql`UPDATE watch_incidents SET healthy_samples = ${healthy}, updated_at = ${at},
        state = ${closes ? "closed" : "open"}, revision = ${revision},
        last_notified_at = ${closes ? sql`${at}` : sql`last_notified_at`}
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
  connected: ReadonlySet<string> | undefined,
  withdrawn: ReadonlySet<string>,
  present: ReadonlySet<string> | undefined,
  failureCapture: number | undefined,
  /** Kinds whose condition has not clearly ended, though nothing warns now. */
  held: ReadonlySet<string>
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
      if (!unknown && failureCapture !== undefined) {
        yield* observeLateFailures(at, failureCapture, signals);
      }
      return;
    }
    for (const signal of signals) {
      yield* processActiveSignal(signal, at);
    }
    if (unknown) {
      return;
    }
    yield* recordHealthyMinute(
      provider,
      at,
      signals,
      paused,
      connected,
      withdrawn,
      present,
      held
    );
  });

export const observeUsageSeals = (at: number, since: number | null) => {
  const signals: Signal[] =
    since === null
      ? []
      : [
          {
            provider: sealClock,
            kind: "usage_seals",
            severity: "warning",
            details: sealSummary(since),
          },
        ];
  return processProvider(
    sealClock,
    at,
    signals,
    false,
    new Set(),
    undefined,
    new Set(),
    undefined,
    undefined,
    new Set()
  );
};

/**
 * Records one minute of current signals. The owner must call this in the same fenced transaction
 * as the runtime-generation check. A newer capture within the minute can supply a
 * late failure without advancing the other signals again. A missing signal counts as
 * healthy only if that provider had a known reading; unknown markers pause shortfalls and
 * recovery. Critical signals and failures from a completed interval open at once.
 * Other warnings need two consecutive observations.
 */
export const evaluate = (input: {
  readonly at: number;
  /** Providers with a current inventory reading, including those with no active incident. */
  readonly observedProviders: readonly string[];
  /** Fresh captures eligible for a failure verdict if this minute already ran. */
  readonly failureCaptures?: ReadonlyMap<string, number>;
  readonly signals: readonly Signal[];
  /** Missing evidence for one kind must not hide unrelated recoveries. */
  /** When observing inventory, only confirmed connections can clear a disconnect. */
  readonly connected?: ReadonlySet<string>;
  /** Accounts an administrator disconnected on purpose: their disconnect alarm closes quietly. */
  readonly withdrawn?: ReadonlySet<string>;
  /** Every account in the inventory, read or not. */
  readonly present?: ReadonlySet<string>;
  readonly paused?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Providers whose capacity has not come back yet, though nothing runs out soon. */
  readonly short?: ReadonlySet<string>;
  /** Providers whose dial is not yet clearly above the reserve. */
  readonly nearReserve?: readonly string[] | undefined;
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
        input.connected,
        input.withdrawn ?? new Set<string>(),
        input.present,
        input.failureCaptures?.get(provider),
        new Set([
          ...(input.short?.has(provider) === true ? ["capacity"] : []),
          ...(input.nearReserve?.includes(provider) === true
            ? ["reserve"]
            : []),
        ])
      );
    }
    if (input.connected && input.observedProviders.length > 0) {
      yield* closeVanished(providers, input.at);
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
    provider: incidentProvider(row.provider),
    severity: row.severity,
    updatedAt: row.updated_at,
  }));
});
