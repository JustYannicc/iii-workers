/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Withings' answers as its API documentation and real answers show them: the body inside
// `{ status, body }`. Unknown keys are dropped, nearly every field may be missing or null, and an
// empty map may come as `[]` (Withings' PHP writes an empty object as an empty list).
import { Predicate, Schema } from "effect";

const opt = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const num = opt(Schema.Finite);
const text = opt(Schema.String);

/** A map from names (or epochs) to values, or `[]` for an empty one. */
export const MapOf = <S extends Schema.Top>(value: S) =>
  Schema.Union([Schema.Record(Schema.String, value), Schema.Tuple([])]);

/** Whether another page follows: 0/1 on v1 endpoints, true/false on v2. */
const More = opt(Schema.Union([Schema.Boolean, Schema.Finite]));

export const Measure = Schema.Struct({
  type: Schema.Finite,
  unit: Schema.Finite,
  value: Schema.Finite,
});

export const MeasureGroup = Schema.Struct({
  attrib: num,
  category: num,
  created: num,
  date: Schema.Finite,
  deviceid: text,
  grpid: Schema.Finite,
  measures: Schema.Array(Measure),
  model: opt(Schema.Union([Schema.String, Schema.Finite])),
  model_id: num,
  modified: num,
});
export type MeasureGroup = typeof MeasureGroup.Type;

export const Getmeas = Schema.Struct({
  measuregrps: Schema.Array(MeasureGroup),
  more: More,
  offset: num,
  timezone: text,
  updatetime: num,
});

/** One day of activity, as Withings counts it. */
export const ActivityDay = Schema.Struct({
  active: num,
  brand: num,
  calories: num,
  date: Schema.String,
  deviceid: text,
  distance: num,
  elevation: num,
  hr_average: num,
  hr_max: num,
  hr_min: num,
  hr_zone_0: num,
  hr_zone_1: num,
  hr_zone_2: num,
  hr_zone_3: num,
  intense: num,
  is_tracker: opt(Schema.Boolean),
  model: opt(Schema.Union([Schema.String, Schema.Finite])),
  model_id: num,
  modelid: num,
  moderate: num,
  modified: num,
  soft: num,
  steps: num,
  timezone: text,
  totalcalories: num,
});
export type ActivityDay = typeof ActivityDay.Type;

/** The numbers Getactivity is asked for. */
export const ACTIVITY_FIELDS =
  "steps,distance,elevation,soft,moderate,intense,active,calories,totalcalories,hr_average,hr_min,hr_max,hr_zone_0,hr_zone_1,hr_zone_2,hr_zone_3";

export const Getactivity = Schema.Struct({
  activities: Schema.Array(ActivityDay),
  more: More,
  offset: num,
});

/** A record's own numbers, by Withings' names; anything that is not a number is dropped. */
const Data = opt(MapOf(Schema.Unknown));

export const Workout = Schema.Struct({
  attrib: num,
  category: Schema.Finite,
  data: Data,
  date: text,
  deviceid: text,
  enddate: Schema.Finite,
  id: Schema.Finite,
  model: opt(Schema.Union([Schema.String, Schema.Finite])),
  model_id: num,
  modified: num,
  startdate: Schema.Finite,
  timezone: text,
});
export type Workout = typeof Workout.Type;

export const WORKOUT_FIELDS =
  "calories,intensity,manual_distance,manual_calories,hr_average,hr_min,hr_max,hr_zone_0,hr_zone_1,hr_zone_2,hr_zone_3,pause_duration,algo_pause_duration,spo2_average,steps,distance,elevation,pool_laps,strokes,pool_length";

export const Getworkouts = Schema.Struct({
  more: More,
  offset: num,
  series: Schema.Array(Workout),
});

export const SleepSummary = Schema.Struct({
  created: num,
  data: Data,
  date: Schema.String,
  enddate: Schema.Finite,
  hash_deviceid: text,
  id: Schema.Finite,
  model: num,
  model_id: num,
  modified: num,
  startdate: Schema.Finite,
  timezone: text,
});
export type SleepSummary = typeof SleepSummary.Type;

/** Every field Getsummary can answer; those of a plan the app lacks are simply absent. */
export const SLEEP_FIELDS = [
  "total_timeinbed",
  "total_sleep_time",
  "asleepduration",
  "lightsleepduration",
  "remsleepduration",
  "deepsleepduration",
  "sleep_efficiency",
  "sleep_latency",
  "wakeup_latency",
  "wakeupduration",
  "wakeupcount",
  "waso",
  "nb_rem_episodes",
  "out_of_bed_count",
  "hr_average",
  "hr_min",
  "hr_max",
  "rr_average",
  "rr_min",
  "rr_max",
  "breathing_disturbances_intensity",
  "snoring",
  "snoringepisodecount",
  "sleep_score",
  "apnea_hypopnea_index",
  "mvt_score_avg",
  "rmssd_start_avg",
  "rmssd_end_avg",
  "core_body_temperature_min",
  "core_body_temperature_max",
  "core_body_temperature_average",
].join(",");

export const Getsummary = Schema.Struct({
  more: More,
  offset: num,
  series: Schema.Array(SleepSummary),
});

/** The high-frequency series Sleep Get can answer, each a map from epoch to value. */
export const SERIES_FIELDS = [
  "hr",
  "rr",
  "snoring",
  "rmssd",
  "sdnn_1",
  "mvt_score",
] as const;
export type SeriesField = (typeof SERIES_FIELDS)[number];

const Series = opt(MapOf(Schema.NullOr(Schema.Finite)));

export const SleepSegment = Schema.Struct({
  enddate: Schema.Finite,
  hr: Series,
  mvt_score: Series,
  rmssd: Series,
  rr: Series,
  sdnn_1: Series,
  snoring: Series,
  startdate: Schema.Finite,
  state: Schema.Finite,
});
export type SleepSegment = typeof SleepSegment.Type;

// The spec says an object; real answers send a list of segments.
export const SleepGet = Schema.Struct({
  series: Schema.Union([Schema.Array(SleepSegment), MapOf(SleepSegment)]),
});

export const Device = Schema.Struct({
  battery: text,
  deviceid: text,
  first_session_date: num,
  hash_deviceid: text,
  last_session_date: num,
  model: text,
  model_id: num,
  timezone: text,
  type: text,
});

export const Getdevice = Schema.Struct({ devices: Schema.Array(Device) });

/** Heart v2 - List: ECG recordings, with a BPM Core's blood pressure and stethoscope beside them. */
export const HeartList = Schema.Struct({
  more: More,
  offset: num,
  series: Schema.Array(
    Schema.Struct({
      bloodpressure: opt(Schema.Struct({ diastole: num, systole: num })),
      ecg: opt(Schema.Struct({ afib: num, signalid: num })),
      heart_rate: num,
      model: opt(Schema.Union([Schema.String, Schema.Finite])),
      stetho: opt(Schema.Struct({ signalid: num, vhd: num })),
      timestamp: Schema.Finite,
    })
  ),
});

/** Heart v2 - Get: one ECG's trace. */
export const HeartGet = Schema.Struct({
  heart_rate: opt(Schema.Struct({ value: num })),
  model: opt(Schema.Union([Schema.String, Schema.Finite])),
  sampling_frequency: Schema.Finite,
  signal: Schema.Array(Schema.Finite),
  wearposition: num,
});

/** User v2 - Getgoals; a goal the person never set is absent. */
export const Getgoals = Schema.Struct({
  goals: Schema.Struct({
    sleep: num,
    steps: num,
    weight: opt(Schema.Struct({ unit: Schema.Finite, value: Schema.Finite })),
  }),
});

export const Intraday = Schema.Struct({
  series: MapOf(MapOf(Schema.Unknown)),
});

type MapOrList<V> = Readonly<Record<string, V>> | readonly [];

const isList = <V>(map: MapOrList<V>): map is readonly [] => Array.isArray(map);

/** A map that may have come as `[]`, as entries. */
export const entriesOf = <V>(
  map: MapOrList<V> | null | undefined
): (readonly [string, V])[] =>
  map === null || map === undefined || isList(map) ? [] : Object.entries(map);

/** The numbers in a record's `data`, by Withings' names. */
export const numbersOf = <V>(
  map: MapOrList<V> | null | undefined
): Record<string, number> =>
  Object.fromEntries(
    entriesOf(map).filter(
      (entry): entry is readonly [string, V & number] =>
        Predicate.isNumber(entry[1]) && Number.isFinite(entry[1])
    )
  );

/** Whether a page says another follows. */
export const moreOf = (more: boolean | number | null | undefined): boolean =>
  more === true || (Predicate.isNumber(more) && more !== 0);
