// All SQL fragments come from the versioned layout. No row value or
// operator input becomes a path or identifier.
const invalid = "'NaN'::numeric";
const documentTime = (column: string, expression: string) =>
  `CASE WHEN ${column} IS JSON OBJECT WITH UNIQUE KEYS AND pg_input_is_valid(${column},'jsonb')
     THEN ${expression} ELSE ${invalid} END`;

const latest = (column: string, path: string) =>
  `(SELECT max(value::numeric) FROM jsonb_path_query((${column})::jsonb,'${path}') AS stamp(value))`;

// Monday plus seven days and the one-day upload grace period.
const releaseTime = `CASE WHEN week ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND pg_input_is_valid(week,'date') THEN
    CASE WHEN extract(isodow FROM week::date)=1
      THEN extract(epoch FROM (week::date + 8)::timestamp)*1000
      ELSE ${invalid} END
    ELSE ${invalid} END`;

const observations = (column: string, ...paths: string[]) =>
  documentTime(
    column,
    `greatest(${paths.map((path) => latest(column, path)).join(",")})`
  );

// The hourly message is a separate signed projection. Bound its embedded
// times here. Trust in that publication still needs its own issuer and pin.
const hourlyWeeks = `(SELECT max(CASE WHEN recorded >= (${releaseTime}) THEN recorded ELSE ${invalid} END)
  FROM (SELECT row->>'week' AS week,(row->'recordedAt')::numeric AS recorded
    FROM jsonb_path_query(message::jsonb,'$.payload.telemetry.toolWeeks.rows[*]') AS entries(row)) AS reports)`;

const hourly = documentTime(
  "message",
  `greatest(
  ${latest("message", "$.cutoff.capturedAtMs")},
  ${latest("message", "$.cutoff.fencedAtMs")},
  ${latest("message", "$.payload.coverage.firstBucket")},
  ${latest("message", "$.payload.telemetry.deliveries[*].bucket")},
  ${latest("message", "$.payload.telemetry.seals[*].bucket")} + 900000,
  ${latest("message", "$.payload.telemetry.rates[*].retrieved")},
  ${hourlyWeeks})`
);

const prices = "(policy::jsonb->>'json')";
const policy = documentTime(
  "policy",
  documentTime(prices, latest(prices, "$.prices[*].priceAsOf"))
);

const release = (key: string) =>
  documentTime(
    "payload",
    `CASE
  WHEN ${key} = week THEN ${releaseTime} ELSE ${invalid} END`
  );

// Return an event time in Unix milliseconds. Only these rules can omit
// a time from the comparison. The full record still enters the digest.
const rules = {
  // identifiers, measurements, flags and non-temporal content
  data: null,
  // sequence positions, revision and generation are not clocks
  order: null,
  // opaque thread references or human text
  external: null,
  // retry, redemption, calendar high water or other future limit
  marker: null,
  // before/expected windows[].nextRefillAt is a prediction
  refills: null,
  ms: (column: string) => column,
  instant: (column: string) => `extract(epoch FROM ${column})*1000`,
  // Only an observation in a later minute can mark this minute closed.
  minuteClosure: () => "CASE WHEN closed THEN at_ms::numeric + 60000 END",
  closedQuarter: (column: string) => `${column}::numeric + 900000`,
  week: () => releaseTime,
  receipt: () =>
    `CASE WHEN recorded_at >= (${releaseTime}) THEN recorded_at ELSE ${invalid} END`,
  ledgerRelease: () => release("payload::jsonb->>'week'"),
  collectorRelease: () =>
    release(
      "coalesce(payload::jsonb #>> '{report,week}',payload::jsonb->>'week')"
    ),
  // Any pending outbox entry, including a tool week, also holds in the verifier.
  turn: () => "(turn->'bucket')::numeric",
  seal: () => "(certificate->'bucket')::numeric + 900000",
  directory: () =>
    documentTime(
      "document",
      `greatest(
    ${latest("document", "$.credentials[*].issued")},
    ${latest("document", "$.counters[*].minute")} * 60000)`
    ),
  routing: () =>
    observations(
      "body",
      "$.settled[*].settledAt",
      "$.settled[*].observedAt",
      "$.active[*].estimates[*].observedAt"
    ),
  readings: () =>
    observations(
      "payload",
      "$.at",
      "$.routes[*].observedAt",
      "$.routes[*].windows[*].observedAt"
    ),
  notification: () =>
    observations("payload", "$.openedAt", "$.updatedAt", "$.at"),
  policy: () => policy,
  hourly: () => hourly,
};
export type Rule = keyof typeof rules;

const lookup = new Map(Object.entries(rules));
export const bound = (rule: string, column: string) => {
  const expression = lookup.get(rule);
  if (expression === undefined) {
    throw new Error("Unknown classification");
  }
  return expression?.(column);
};
