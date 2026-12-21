// All SQL fragments come from the versioned layout. No row value or
// operator input becomes a path or identifier.
const invalid = "'NaN'::numeric";
const documentTime = (column: string, expression: string) =>
  `CASE WHEN ${column} IS JSON OBJECT WITH UNIQUE KEYS AND pg_input_is_valid(${column},'jsonb')
     THEN ${expression} ELSE ${invalid} END`;

const latest = (column: string, path: string) =>
  `(SELECT max(value::numeric) FROM jsonb_path_query((${column})::jsonb,'${path}') AS stamp(value))`;

// The calendar can look one week ahead. A release instead requires
// the end of the week and one more day of upload grace.
const mondayOffset = (
  days: -7 | 8
) => `CASE WHEN week ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND pg_input_is_valid(week,'date') THEN
    CASE WHEN extract(isodow FROM week::date)=1
      THEN extract(epoch FROM (week::date + (${days}))::timestamp)*1000
      ELSE ${invalid} END
    ELSE ${invalid} END`;

const releaseTime = mondayOffset(8);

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

// The v2 writer separates observation times from reset deadlines.
// Unknown formats cannot establish a restore cutoff.
const watchTime = documentTime(
  "payload",
  `(SELECT CASE
  WHEN NOT doc ? 'v' AND jsonb_typeof(doc->'routes')='array' THEN
    greatest(${latest("doc", "$.at")},${latest("doc", "$.routes[*].observedAt")},
      ${latest("doc", "$.routes[*].windows[*].observedAt")})
  WHEN doc->'v'='2'::jsonb AND jsonb_typeof(doc->'at')='number'
    AND jsonb_typeof(doc->'layout')='string' AND jsonb_typeof(doc->'values')='array'
    AND jsonb_typeof(doc->'routes')='array' THEN
    greatest((doc->'at')::numeric,
      (SELECT max(CASE WHEN jsonb_typeof(value->'observedAt')='number' THEN (value->'observedAt')::numeric ELSE ${invalid} END)
       FROM jsonb_array_elements(doc->'routes') AS stamps(value)))
  ELSE ${invalid} END FROM (SELECT payload::jsonb AS doc OFFSET 0) AS capture)`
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
  // Unbounded lease duration or a proposed grant redemption
  marker: null,
  // before/expected windows[].nextRefillAt is a prediction
  refills: null,
  ms: (column: string) => column,
  instant: (column: string) => `extract(epoch FROM ${column})*1000`,
  // Bound the earliest possible write of a future deadline using the
  // producer's hard maximum, even when its preceding event is missing.
  calendar: () => mondayOffset(-7),
  cooldown: () => "blocked_until - 86400000",
  retry: () => "extract(epoch FROM retry_at)*1000 - 300000",
  drain: () => "extract(epoch FROM drain_deadline)*1000 - 120000",
  availability: () => `CASE
    WHEN status IN ('claimed','sent') OR failed_at IS NULL THEN available_at
    WHEN status IN ('pending','dead') AND available_at <= failed_at + 86400000
      THEN failed_at
    ELSE ${invalid} END`,
  // Only an observation in a later minute can mark this minute closed.
  minuteClosure: () => "CASE WHEN closed THEN at_ms::numeric + 60000 END",
  closedQuarter: (column: string) => `${column}::numeric + 900000`,
  // First start and takeover can reserve the next quarter boundary.
  cursor: (column: string) => `${column}::numeric - 900000`,
  // Only a pending opening and its matching loss can name the open
  // slot. A prefix and every finalized range must already be closed.
  rangeEnd: () => `CASE WHEN opening AND finalized_at IS NULL
    AND first_bucket = through_bucket AND EXISTS (
      SELECT FROM public.ledger_usage_losses l WHERE l.opening
        AND l.generation=t.generation AND l.bucket=t.through_bucket)
    THEN through_bucket ELSE through_bucket::numeric + 900000 END`,
  loss: () => `CASE WHEN opening AND EXISTS (
      SELECT FROM public.gateway_usage_ranges r WHERE r.opening
        AND r.generation=t.generation AND r.finalized_at IS NULL
        AND r.first_bucket=t.bucket AND r.through_bucket=t.bucket)
    THEN bucket ELSE bucket::numeric + 900000 END`,
  finalized: () => `CASE WHEN finalized_at < through_bucket::numeric + 900000
    THEN ${invalid} ELSE finalized_at END`,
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
  // POOL_PIN_MS is a positive signed 32-bit interval. Provider resets
  // and Retry-After values do not have that bound.
  routing: () =>
    documentTime(
      "body",
      `greatest(
      ${latest("body", "$.settled[*].settledAt")},
      ${latest("body", "$.settled[*].observedAt")},
      ${latest("body", "$.active[*].estimates[*].observedAt")},
      ${latest("body", "$.pins[*].until")} - 2147483647)`
    ),
  readings: () => watchTime,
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
