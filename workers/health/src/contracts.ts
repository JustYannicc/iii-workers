/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// What the health layer offers, and what it asks of a source. Consumers read samples, daily
// summaries, sleep, workouts and changes here, whatever recorded them; a source worker serves
// `<provider>::health::pull` with `pullContract(provider)` and hands records in these shapes, or a
// client pushes them with `health::ingest`. Callers import this file (`health/contracts`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { KIND_IDS } from "./kinds.ts";

export { KIND_IDS, KINDS, toCanonical, unitOf } from "./kinds.ts";

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

export const Kind = Schema.Literals(KIND_IDS).annotate({
  description:
    "A kind of measurement; health::kinds::list names them with their units.",
});
export type Kind = typeof Kind.Type;

const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/u;

/** A moment, written as ISO 8601 with `Z` or an offset. */
export const Instant = Schema.String.check(
  Schema.isPattern(INSTANT),
  Schema.makeFilter(
    (value: string) =>
      !Number.isNaN(Date.parse(value)) || "not a real date and time"
  )
).annotate({
  description:
    "A moment as ISO 8601 with Z or an offset, such as 2026-12-10T22:14:00Z.",
});

/** A calendar day as the person lived it, in their own time zone. */
export const LocalDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u)
).annotate({ description: "A day in the person's own time zone, YYYY-MM-DD." });

/** Minutes east of UTC where and when a record was made. */
export const Offset = Schema.Int.check(
  Schema.isBetween({ maximum: 840, minimum: -720 })
).annotate({
  description:
    "Minutes east of UTC where the record was made: 60 in Berlin in winter, -300 in New York.",
});

const TimeZone = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/u)
).annotate({
  description:
    "The IANA time zone the record was made in, such as Europe/Berlin, when the source gives a zone and not an offset.",
});

/** A provider's own id for a record: the same record always has the same key. */
const Key = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(200)
).annotate({
  description:
    "The source's own id for the record, the same every time it is handed in, so handing it in again updates it.",
});

const Label = Schema.String.check(Schema.isMaxLength(200));

/** Which device or app inside a provider's account made a record. */
export const Origin = Schema.Struct({
  app: optional(
    Label,
    "The app that wrote it, such as com.fitbit.FitbitMobile."
  ),
  device: optional(
    Label,
    "The device that measured it, such as Sleep Analyzer or Fitbit Air."
  ),
});
export type Origin = typeof Origin.Type;

const when = {
  offset: optional(Offset, "Minutes east of UTC when it was made."),
  origin: optional(
    Origin,
    "The device or app inside the account that made it."
  ),
  time_zone: optional(
    TimeZone,
    "Its IANA time zone, when the source gives a zone and not an offset."
  ),
};

const Details = Schema.Record(Schema.String, Schema.Finite).annotate({
  description:
    "The source's own numbers for it, by the source's own names (Withings' snoring seconds, breathing disturbances): kept, never translated.",
});

export const SampleRecord = Schema.Struct({
  details: optional(
    Details,
    "The source's own numbers for it, such as a toothbrush's coverage and pressure."
  ),
  end: optional(
    Instant,
    "When it ended; left out for a reading at one moment."
  ),
  key: Key,
  kind: Kind,
  start: Instant.annotate({
    description: "When it began, or the moment of a reading.",
  }),
  type: Schema.Literal("sample"),
  unit: optional(
    Schema.String,
    "Its unit, when not the kind's own: lb for weight, km for distance, kJ for energy, degF."
  ),
  value: Schema.Finite,
  ...when,
});
export type SampleRecord = typeof SampleRecord.Type;

export const DailyRecord = Schema.Struct({
  date: LocalDate,
  kind: Kind,
  type: Schema.Literal("daily"),
  unit: optional(Schema.String, "Its unit, when not the kind's own."),
  value: Schema.Finite,
  origin: when.origin,
}).annotate({
  description:
    "A day's total or value as the source itself counts it (Withings' daily steps, Apple's activity summary). It wins over the same source's samples for that day.",
});
export type DailyRecord = typeof DailyRecord.Type;

export const Stage = Schema.Literals([
  "awake",
  "light",
  "deep",
  "rem",
  "asleep",
  "in_bed",
  "out_of_bed",
]).annotate({
  description:
    "awake, light, deep or rem; asleep where the source does not tell stages apart; in_bed and out_of_bed for time around sleep.",
});
export type Stage = typeof Stage.Type;

/** Seconds in each stage; a stage the night did not have, or the source does not tell, is left out. */
export const StageSeconds = Schema.Struct({
  asleep: Schema.optionalKey(Schema.Finite),
  awake: Schema.optionalKey(Schema.Finite),
  deep: Schema.optionalKey(Schema.Finite),
  in_bed: Schema.optionalKey(Schema.Finite),
  light: Schema.optionalKey(Schema.Finite),
  out_of_bed: Schema.optionalKey(Schema.Finite),
  rem: Schema.optionalKey(Schema.Finite),
});
export type StageSeconds = typeof StageSeconds.Type;

export const StageSpan = Schema.Struct({
  end: Instant,
  stage: Stage,
  start: Instant,
});

export const SleepRecord = Schema.Struct({
  details: optional(Details, "The source's own numbers."),
  end: Instant,
  key: Key,
  score: optional(Schema.Finite, "The source's own sleep score, 0 to 100."),
  stages: Schema.Array(StageSpan).annotate({
    description:
      "The night as spans of stages, in order; empty when the source gives only totals.",
  }),
  stage_seconds: optional(
    StageSeconds,
    "Seconds in each stage, when the source counts them itself rather than giving spans."
  ),
  start: Instant,
  type: Schema.Literal("sleep"),
  ...when,
});
export type SleepRecord = typeof SleepRecord.Type;

export const WorkoutRecord = Schema.Struct({
  activity: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(80)
  ).annotate({
    description:
      "What it was, in lowercase words: walking, running, cycling, swimming, strength, yoga, hiking, other.",
  }),
  details: optional(Details, "The source's own numbers."),
  distance: optional(Schema.Finite, "Metres covered."),
  end: Instant,
  energy: optional(Schema.Finite, "Kilocalories burned."),
  heart_rate_average: optional(Schema.Finite, "Average heart rate, bpm."),
  heart_rate_max: optional(Schema.Finite, "Highest heart rate, bpm."),
  key: Key,
  start: Instant,
  steps: optional(Schema.Finite, "Steps taken."),
  type: Schema.Literal("workout"),
  ...when,
});
export type WorkoutRecord = typeof WorkoutRecord.Type;

export const Deletion = Schema.Struct({
  // A daily record's key holds its device and app labels too, so it may be longer than a key.
  key: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(620)
  ).annotate({
    description:
      "The key it was handed in under; for a daily record, <kind>/<date>/<device>/<app>, an origin part left empty when the record named none.",
  }),
  of: Schema.Literals(["sample", "daily", "sleep", "workout"]),
  type: Schema.Literal("deleted"),
});
export type Deletion = typeof Deletion.Type;

export const HealthRecord = Schema.Union([
  SampleRecord,
  DailyRecord,
  SleepRecord,
  WorkoutRecord,
  Deletion,
]);
export type HealthRecord = typeof HealthRecord.Type;

const Provider = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u)
).annotate({
  description:
    "Who the data comes from, as a worker name: withings, google-health, apple-health, health-connect.",
});
const AccountName = Schema.String.check(Schema.isMaxLength(100)).annotate({
  description:
    "The account at the provider, as connect names it; empty for the default.",
});

// ---------------------------------------------------------------------------------------------
// What a source serves

/** The fixed Google Health page a person opens to set up an account. */
export const GOOGLE_HEALTH_SET_UP_URL = "https://fitbit.google.com/auth/signup";

export class PullRefused extends Schema.TaggedError<PullRefused>()(
  "PullRefused",
  {
    reason: Schema.String,
    sign_in_url: Schema.optionalKey(Schema.String),
    set_up_url: Schema.optionalKey(Schema.Literal(GOOGLE_HEALTH_SET_UP_URL)),
  }
) {
  override get message() {
    return this.reason;
  }
}

export const PullInput = Schema.Struct({
  cursor: optional(
    Schema.String,
    "Where the last pull ended, as the source returned it; left out to start from the beginning."
  ),
});

/**
 * Days a source handed in whole for one type of record: whatever the layer kept from that source
 * for those days and that type, and did not get again, was deleted at the source. For sources
 * with no deletion feed, which re-read recent days instead (Withings, Google Health).
 */
export const Window = Schema.Struct({
  from: LocalDate,
  kind: optional(
    Kind,
    "For samples and daily records, only this kind; every kind unless given."
  ),
  of: Schema.Literals(["sample", "daily", "sleep", "workout"]),
  to: LocalDate,
}).annotate({
  description:
    "Days handed in whole for one type: records of it from this account dated in these days and not in this batch are deleted.",
});
export type Window = typeof Window.Type;

const complete = optional(
  Schema.Array(Window).check(Schema.isMaxLength(500)),
  "Days handed in whole, so what is missing from them was deleted at the source."
);

export const PullOutput = Schema.Struct({
  account: AccountName.annotate({
    description:
      "The account these records belong to, as connect names it; empty for a source with one. A source with several accounts answers for one at a time and keeps where it is in its cursor.",
  }),
  complete,
  cursor: Schema.String.annotate({
    description:
      "Where to start next time. Opaque to the layer, which keeps it.",
  }),
  more: Schema.Boolean.annotate({
    description: "Whether another pull now would find more.",
  }),
  records: Schema.Array(HealthRecord).check(Schema.isMaxLength(5000)),
});
export type PullOutput = typeof PullOutput.Type;

/** What a source's function answers when the service offers no way to do it at all. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  {
    reason: Schema.String.annotate({
      description: "Why the service cannot do it, for a person to read.",
    }),
    route: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Where it can be seen or done instead, such as the vendor's own app, when there is one.",
      })
    ),
  }
) {
  override get message() {
    return this.reason;
  }
}

/**
 * What a source's function answers when the service does offer it, but not through this source:
 * another route would reach it (the vendor's own app, a signed-in session, another API or scope).
 */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String.annotate({
    description:
      "What the person can do, written lower-case as it reads mid-sentence: `the readiness score`.",
  }),
  provider: Schema.String.annotate({
    description: "The source that does not offer it, as a worker name.",
  }),
  reason: Schema.String.annotate({
    description: "Why this source does not do it.",
  }),
  route: Schema.String.annotate({
    description: "The route that would do it, as it reads after `It needs`.",
  }),
}) {
  override get message() {
    const route = this.route.trim().replace(/[.\s]+$/u, "");
    return `${this.provider} does not offer ${this.capability.trim()}: ${this.reason.trim()} It needs ${route}.`;
  }
}

/** The id a source's pull has: `<provider>::health::pull`, found by the layer in the engine. */
export const PULL_SUFFIX = "::health::pull";

/**
 * The function a source serves for the layer: `<provider>::health::pull`, records changed since
 * a cursor. The layer finds every source by this id in the engine's function list, as iii's
 * `judge` finds its providers, and the provider is the id's first part: no setting names one. The
 * source maps its own failures to `PullRefused`, with a sign-in link when a person has to act.
 */
export const pullContract = (provider: string) =>
  defineFunction({
    description: `Records from ${provider} changed since a cursor, in the health layer's shapes. The health worker calls it on its schedule; call health::sync rather than this.`,
    error: Schema.Union([PullRefused, CallFailed]),
    id: `${provider}${PULL_SUFFIX}`,
    input: PullInput,
    internal: true,
    output: PullOutput,
    readOnly: true,
  });

// ---------------------------------------------------------------------------------------------
// What the layer serves

export class RecordsRefused extends Schema.TaggedError<RecordsRefused>()(
  "RecordsRefused",
  {
    reason: Schema.String,
  }
) {
  override get message() {
    return this.reason;
  }
}

export class StoreUnavailable extends Schema.TaggedError<StoreUnavailable>()(
  "StoreUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `The health store could not be reached: ${this.reason}`;
  }
}

const SourceId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
  description: "A source's id, as health::sources::list gives it.",
});

export const Source = Schema.Struct({
  account: Schema.String,
  app: Schema.String,
  device: Schema.String,
  id: SourceId,
  provider: Schema.String,
});
export type Source = typeof Source.Type;

const freshness = {
  incomplete: Schema.Boolean.annotate({
    description:
      "A provider failed its last check or still has more pages to deliver.",
  }),
  source_status: Schema.Array(
    Schema.Struct({
      failed: Schema.NullOr(Schema.Boolean).annotate({
        description:
          "Whether the provider's last check failed, or null without a check.",
      }),
      last_checked_at: Schema.NullOr(Instant),
      last_delivered_at: Schema.NullOr(Instant).annotate({
        description:
          "When this source last handed in records, or null if unknown.",
      }),
      provider: Provider,
      reason: Schema.NullOr(Schema.String),
      source: Schema.NullOr(SourceId).annotate({
        description: "Null when the provider has no known device or app yet.",
      }),
    })
  ),
};

const Limit = Schema.Int.check(
  Schema.isBetween({ maximum: 10_000, minimum: 1 })
);

export const listKinds = defineFunction({
  description:
    "The kinds of measurement the layer knows, each with its unit and how a day of it adds up (sum, average, latest).",
  id: "health::kinds::list",
  title: "List health measurements",
  input: Schema.Struct({}),
  output: Schema.Struct({
    kinds: Schema.Array(
      Schema.Struct({
        aggregate: Schema.Literals(["sum", "average", "latest"]),
        description: Schema.String,
        kind: Kind,
        unit: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const listSources = defineFunction({
  description:
    "Every source that has handed in data: the provider, the account, and the device or app inside it, with ids the other functions filter on.",
  error: StoreUnavailable,
  id: "health::sources::list",
  title: "List health sources",
  input: Schema.Struct({
    provider: optional(Provider, "Only this provider's sources."),
  }),
  output: Schema.Struct({ ...freshness, sources: Schema.Array(Source) }),
  readOnly: true,
});

/** The most days one read of days, nights or workouts spans; a longer history is read in parts. */
export const MAX_DAYS = 400;

const range = {
  from: LocalDate.annotate({
    description: "The first day, in the person's own time zone.",
  }),
  to: LocalDate.annotate({
    description: `The last day, included; at most ${MAX_DAYS} days after from.`,
  }),
};

export const Sample = Schema.Struct({
  date: LocalDate,
  details: Schema.optionalKey(Details),
  end: Instant,
  kind: Kind,
  offset: Offset,
  source: SourceId,
  start: Instant,
  value: Schema.Finite,
});
export type Sample = typeof Sample.Type;

export const listSamples = defineFunction({
  description:
    "Samples of one kind between two days, oldest first, in the kind's own unit, from every source unless narrowed. Pages with next.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::samples::list",
  title: "List individual readings",
  input: Schema.Struct({
    ...range,
    after: optional(
      Schema.String,
      "The next of the previous page, to read on."
    ),
    kind: Kind,
    limit: optional(
      Limit,
      "Most samples in one page, the page_size setting unless given."
    ),
    sources: optional(
      Schema.Array(SourceId).check(Schema.isMaxLength(100)),
      "Only these sources."
    ),
  }),
  output: Schema.Struct({
    ...freshness,
    next: optional(
      Schema.String,
      "Pass as after for the next page; absent on the last."
    ),
    samples: Schema.Array(Sample),
    unit: Schema.String,
  }),
  readOnly: true,
});

export const SourceDay = Schema.Struct({
  count: Schema.Int.annotate({
    description:
      "Samples behind the value; 0 for the source's own daily figure.",
  }),
  from: Schema.Literals(["daily", "samples"]).annotate({
    description:
      "daily when the source counted the day itself, samples when the layer added them up.",
  }),
  source: SourceId,
  value: Schema.Finite,
});

export const Day = Schema.Struct({
  date: LocalDate,
  kind: Kind,
  source: SourceId.annotate({
    description: "The source the value is taken from.",
  }),
  sources: Schema.Array(SourceDay).annotate({
    description:
      "Every source's value for the day, so a consumer can choose differently.",
  }),
  unit: Schema.String,
  value: Schema.Finite.annotate({
    description:
      "The day's value from the source first in the priority setting: one device's steps, never two added together.",
  }),
});
export type Day = typeof Day.Type;

export const listDays = defineFunction({
  description:
    "Daily summaries of some kinds between two days: per day one value from the preferred source, and every source's own. Sums add up, rates average, body measures take the day's last.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::daily::list",
  title: "Read daily health summaries",
  input: Schema.Struct({
    ...range,
    kinds: Schema.Array(Kind).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(30)
    ),
    sources: optional(
      Schema.Array(SourceId).check(Schema.isMaxLength(100)),
      "Only these sources."
    ),
  }),
  output: Schema.Struct({ ...freshness, days: Schema.Array(Day) }),
  readOnly: true,
});

export const Sleep = Schema.Struct({
  asleep_at: optional(
    Instant,
    "When sleep began: the first span of any sleep stage. Only where the source gives spans."
  ),
  asleep_seconds: Schema.Finite.annotate({
    description: "Seconds asleep in any stage.",
  }),
  awake_seconds: optional(
    Schema.Finite,
    "Seconds awake between falling asleep and waking, where the source counts them."
  ),
  chosen: Schema.Boolean.annotate({
    description: "Whether it is the night's sleep from the preferred source.",
  }),
  date: LocalDate.annotate({
    description: "The day it ended on, in the person's own time zone.",
  }),
  details: Details,
  end: Instant.annotate({
    description:
      "When the session ended: out of bed, where the source knows it.",
  }),
  in_bed_seconds: Schema.Finite,
  interruptions: optional(
    Schema.Int,
    "Times awake between falling asleep and waking. Only where the source gives spans; Withings counts its own in details.wakeupcount."
  ),
  key: Schema.String,
  offset: Offset,
  score: Schema.optionalKey(Schema.Finite),
  source: SourceId,
  stage_seconds: StageSeconds,
  stages: Schema.optionalKey(Schema.Array(StageSpan)),
  start: Instant.annotate({
    description: "When the session began: in bed, where the source knows it.",
  }),
  woke_at: optional(
    Instant,
    "When sleep ended: the end of the last span of any sleep stage. Only where the source gives spans."
  ),
});
export type Sleep = typeof Sleep.Type;

export const listSleep = defineFunction({
  description:
    "Sleep sessions that ended between two days, with time in each stage, the source's score and its own numbers; the spans of stages when asked.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::sleep::list",
  title: "List sleep sessions",
  input: Schema.Struct({
    ...range,
    sources: optional(
      Schema.Array(SourceId).check(Schema.isMaxLength(100)),
      "Only these sources."
    ),
    stages: optional(
      Schema.Boolean,
      "Include each night's spans of stages; false unless given."
    ),
  }),
  output: Schema.Struct({ ...freshness, sessions: Schema.Array(Sleep) }),
  readOnly: true,
});

const Clock = Schema.String.check(
  Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)
).annotate({
  description: "A time of day in the person's own time zone, HH:MM.",
});

export const SleepWindow = Schema.Struct({
  asleep_minutes: optional(
    Schema.Finite,
    "Average minutes asleep per night with a record, naps included."
  ),
  bedtime: optional(Clock, "Average start of the night's main sleep."),
  bedtime_deviation_minutes: optional(
    Schema.Finite,
    "Median absolute deviation of bedtime from its median, in minutes."
  ),
  days: Schema.Int.annotate({
    description: "Days in the window, up to and including date.",
  }),
  debt_minutes: Schema.Finite.annotate({
    description:
      "Sleep debt at the window's last night: night by night, a shortfall against the need adds to it and a surplus repays it at sleep_repay_ratio, at most sleep_repay_cap_minutes a night; never below 0. A night without a record neither adds nor repays.",
  }),
  from: LocalDate,
  in_bed_minutes: optional(
    Schema.Finite,
    "Average minutes in bed per night with a record."
  ),
  need_minutes: Schema.Int.annotate({
    description: "The sleep_need_minutes setting it was measured against.",
  }),
  nights: Schema.Int.annotate({
    description:
      "Days in the window with a night recorded; the rest have no data, which is not zero.",
  }),
  regularity: optional(
    Schema.Finite,
    "0 to 100 from the bed and wake deviations: 100 minus two thirds of their average, so 30 minutes is 80 and 120 is 20. Needs two nights."
  ),
  score: optional(
    Schema.Finite,
    "Average of the sources' own sleep scores, where they give one."
  ),
  wake: optional(Clock, "Average end of the night's main sleep."),
  wake_deviation_minutes: optional(
    Schema.Finite,
    "Median absolute deviation of wake time from its median, in minutes."
  ),
});
export type SleepWindow = typeof SleepWindow.Type;

export const sleepStats = defineFunction({
  description:
    "Readings derived from the nights before a day, over windows of days (14 and 90 unless given): sleep debt against the sleep_need_minutes setting, average time asleep and in bed, bed and wake times with their regularity, and score. Uses each day's chosen nights.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::sleep::stats",
  title: "Read sleep trends",
  input: Schema.Struct({
    date: LocalDate.annotate({
      description: "The last day of every window, included.",
    }),
    windows: optional(
      Schema.Array(
        Schema.Int.check(Schema.isBetween({ maximum: 400, minimum: 1 }))
      ).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
      "Window lengths in days; 14 and 90 unless given."
    ),
  }),
  output: Schema.Struct({ ...freshness, windows: Schema.Array(SleepWindow) }),
  readOnly: true,
});

export const Workout = Schema.Struct({
  activity: Schema.String,
  date: LocalDate,
  details: Details,
  distance: Schema.optionalKey(Schema.Finite),
  end: Instant,
  energy: Schema.optionalKey(Schema.Finite),
  heart_rate_average: Schema.optionalKey(Schema.Finite),
  heart_rate_max: Schema.optionalKey(Schema.Finite),
  key: Schema.String,
  offset: Offset,
  source: SourceId,
  start: Instant,
  steps: Schema.optionalKey(Schema.Finite),
});
export type Workout = typeof Workout.Type;

export const listWorkouts = defineFunction({
  description:
    "Workouts that started between two days, with distance, energy and heart rate where known.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::workouts::list",
  title: "List workouts",
  input: Schema.Struct({
    ...range,
    activity: optional(Schema.String, "Only this activity, such as running."),
    sources: optional(
      Schema.Array(SourceId).check(Schema.isMaxLength(100)),
      "Only these sources."
    ),
  }),
  output: Schema.Struct({ ...freshness, workouts: Schema.Array(Workout) }),
  readOnly: true,
});

export const Covered = Schema.Struct({
  count: Schema.Int,
  days: Schema.Int.annotate({ description: "Days with at least one record." }),
  first: LocalDate,
  last: LocalDate,
  of: Schema.String.annotate({ description: "A kind, or sleep, or workout." }),
  source: SourceId,
});

export const coverage = defineFunction({
  description:
    "Which source has data of which kind for which days: first and last day, days covered and count. Answers whether a history (an Apple Health transfer, a device change) arrived, and from where.",
  error: StoreUnavailable,
  id: "health::coverage",
  title: "Check health data coverage",
  input: Schema.Struct({
    provider: optional(Provider, "Only this provider's sources."),
  }),
  output: Schema.Struct({
    ...freshness,
    covered: Schema.Array(Covered),
    sources: Schema.Array(Source),
  }),
  readOnly: true,
});

export const Change = Schema.Struct({
  date: LocalDate.annotate({
    description:
      "The day it belongs to, in the person's own time zone; for forgotten, the first day the source had.",
  }),
  deleted: Schema.Boolean,
  key: Schema.String.annotate({
    description: "The record's key; empty for forgotten.",
  }),
  kind: Schema.optionalKey(Kind),
  seq: Schema.Int,
  source: SourceId,
  to: optional(
    LocalDate,
    "For forgotten, the last day the source had: every record of it from date to here is gone."
  ),
  type: Schema.Literals([
    "sample",
    "daily",
    "sleep",
    "workout",
    "forgotten",
  ]).annotate({
    description:
      "The record's type, or forgotten: a source whose records were all deleted at once, the source itself included; read its days again.",
  }),
});
export type Change = typeof Change.Type;

export const listChanges = defineFunction({
  description:
    "What changed since a cursor: each record added, changed or deleted, with its day and kind, oldest change first. Keep the returned cursor and pass it next time; a consumer that keeps a score reads the days named here again.",
  error: StoreUnavailable,
  id: "health::changes::list",
  title: "List changes to health data",
  input: Schema.Struct({
    after: optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      "The cursor of the last call; 0 or left out for everything."
    ),
    limit: optional(
      Limit,
      "Most changes in one answer, the page_size setting unless given."
    ),
  }),
  output: Schema.Struct({
    ...freshness,
    changes: Schema.Array(Change),
    cursor: Schema.Int.annotate({ description: "Pass as after next time." }),
    more: Schema.Boolean,
  }),
  readOnly: true,
});

export const Ingested = Schema.Struct({
  changed: Schema.Int.annotate({
    description: "Records that were new or differed from what was kept.",
  }),
  cursor: Schema.Int.annotate({
    description: "The layer's change cursor after this batch.",
  }),
  received: Schema.Int,
  refused: Schema.Array(
    Schema.Struct({ index: Schema.Int, reason: Schema.String })
  ).annotate({
    description:
      "Records that were not kept, by their place in the batch, and why.",
  }),
});
export type Ingested = typeof Ingested.Type;

export const ingest = defineFunction({
  callerBound: true,
  description:
    "Hands in records from a source that pushes, such as a phone client reading Health Connect or an Apple Health import. The provider is the calling worker, as the engine names it; a call from no worker is refused. Records are matched by key, so handing one in again updates it.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::ingest",
  title: "Record health data",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: optional(
      AccountName,
      "The account at the provider; empty unless the provider has several."
    ),
    complete,
    records: Schema.Array(HealthRecord).check(Schema.isMaxLength(5000)),
  }),
  output: Ingested,
});

export const Forgotten = Schema.Struct({
  cursor: Schema.Int.annotate({
    description: "The layer's change cursor after the deletion.",
  }),
  deleted: Schema.Int.annotate({
    description: "Records deleted, values and all.",
  }),
  sources: Schema.Int.annotate({ description: "Sources deleted." }),
});

export const forgetSource = defineFunction({
  description:
    "Deletes everything one provider (or one account of it) handed in: its records with their values, times and stages, its sources with their device names, and where it was pulled to. Consumers see one forgotten change per source. For an import that went wrong; a source still running hands its records in again at its next sync.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::sources::forget",
  title: "Forget a health source",
  input: takesOnly(
    Schema.Struct({
      account: optional(
        AccountName,
        "Only this account; every account of the provider unless given."
      ),
      provider: Provider,
    })
  ),
  output: Forgotten,
});

export const forgetEverything = defineFunction({
  description:
    "Deletes everything the layer keeps about the person: every record, source and pull position. Nothing of it stays in the store. Sources still running hand their records in again at their next sync, so stop them first to keep nothing.",
  error: Schema.Union([StoreUnavailable, RecordsRefused]),
  id: "health::everything::forget",
  title: "Forget all health data",
  input: takesOnly(
    Schema.Struct({
      confirm: Schema.Literal("forget everything").annotate({
        description:
          "The words forget everything, so a call that meant something else cannot do it.",
      }),
    })
  ),
  output: Forgotten,
});

export const Pulled = Schema.Struct({
  account: Schema.String.annotate({
    description: "The account the last answer was for.",
  }),
  changed: Schema.Int,
  pages: Schema.Int,
  provider: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  received: Schema.Int,
  sign_in_url: Schema.optionalKey(Schema.String),
  set_up_url: Schema.optionalKey(
    Schema.Literal(GOOGLE_HEALTH_SET_UP_URL).annotate({
      description:
        "The fixed Google Health page to set up an account, when that is why its pull failed.",
    })
  ),
  status: Schema.Literals(["done", "more", "failed"]).annotate({
    description:
      "done when the source had nothing more; more when the page limit stopped it (the next sync goes on); failed with reason.",
  }),
});
export type Pulled = typeof Pulled.Type;

export const sync = defineFunction({
  description:
    "Pulls every source now, from where each stopped, and keeps what changed: every worker on the engine that serves <provider>::health::pull. Runs on its own schedule too.",
  error: StoreUnavailable,
  id: "health::sync",
  title: "Sync health sources",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      providers: optional(
        Schema.Array(Provider).check(Schema.isMaxLength(50)),
        "Only these providers, of those on the engine."
      ),
    })
  ),
  output: Schema.Struct({ cursor: Schema.Int, pulled: Schema.Array(Pulled) }),
});

export const Changed = Schema.Struct({
  after: Schema.Int.annotate({
    description:
      "The cursor before the change; health::changes::list with it lists what changed.",
  }),
  changed: Schema.Int,
  cursor: Schema.Int,
  first: LocalDate.annotate({
    description: "The earliest day a change belongs to.",
  }),
  kinds: Schema.Array(Schema.String).annotate({
    description: "The kinds changed, and sleep or workout.",
  }),
  last: LocalDate,
  provider: Schema.String,
});
export type Changed = typeof Changed.Type;

export const changed = defineFunction({
  description:
    "Raised by health at most once after records change; it may be lost, and health::changes::list from after is the record. It names the kinds, days and cursors, never a value. Only health raises it.",
  id: "health::on-changed",
  title: "Health data changed",
  input: Changed,
  output: Changed,
  private: true,
});

const SourceChange = Schema.Struct({
  event_id: Schema.String,
  failed: Schema.Boolean,
  provider: Provider,
});

export const sourceChanged = defineFunction({
  description:
    "Raised once when a provider starts failing or answers again. Read health::sources::list for its current status.",
  id: "health::on-source-changed",
  input: SourceChange,
  output: SourceChange,
  private: true,
  title: "Health source failed or recovered",
});
