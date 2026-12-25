// A mute timing's time interval in words, `monday:friday 12:00-13:00 Europe/Lisbon`, since as JSON one
// alone fills the line a person reads. Two that mean the same read the same. As Grafana takes them from
// Alertmanager: https://prometheus.io/docs/alerting/latest/configuration/#time_interval-0. Pure.
import { Schema } from "effect";

type Json = typeof Schema.Json.Type;

const DAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const some = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));
const Ranges = some(Schema.Array(Schema.String));
const Interval = Schema.Struct({
  days_of_month: Ranges,
  location: some(Schema.String),
  months: Ranges,
  times: some(
    Schema.Array(
      Schema.Struct({ end_time: Schema.String, start_time: Schema.String })
    )
  ),
  weekdays: Ranges,
  years: Ranges,
});
/** Read strictly: a key the worker does not know is one the words would leave out. */
const read = Schema.decodeUnknownOption(Interval, {
  onExcessProperty: "error",
});

/** One end of a range as it is said, or undefined for what is none. */
type End = (written: string) => string | undefined;
const dayOf: End = (written) => DAYS.find((day) => day === written);
const monthOf: End = (written) =>
  MONTHS.find((month, at) => month === written || `${at + 1}` === written);
const numberOf =
  (pattern: RegExp): End =>
  (written) =>
    pattern.test(written) ? written : undefined;
const DATE = numberOf(/^-?(?:[1-9]|[12]\d|3[01])$/u);
const YEAR = numberOf(/^\d{4}$/u);
const TIME = /^(?:[01]\d|2[0-4]):[0-5]\d$/u;
const ZONE = /^[A-Za-z][A-Za-z0-9_+/-]{0,40}$/u;

/** `monday:friday`, or one day for a range of one. */
const rangeOf = (written: string, end: End) => {
  const [from, to, ...more] = written
    .toLowerCase()
    .split(":")
    .map((part) => end(part.trim()));
  if (from === undefined || more.length > 0) {
    return;
  }
  if (!written.includes(":")) {
    return from;
  }
  return to === undefined || to === from ? to : `${from}:${to}`;
};

/** Every range of a part, or undefined when one of them cannot be read. */
const rangesOf = (
  written: readonly string[] | null | undefined,
  end: End,
  what = ""
) => {
  const ranges = (written ?? []).map((one) => rangeOf(one, end));
  if (ranges.includes(undefined)) {
    return;
  }
  return ranges.length === 0 ? "" : `${what}${ranges.join("+")}`;
};

const timesOf = (times: (typeof Interval.Type)["times"]) =>
  (times ?? []).every(
    ({ end_time: end, start_time: start }) => TIME.test(start) && TIME.test(end)
  )
    ? (times ?? [])
        .map(({ end_time: end, start_time: start }) => `${start}-${end}`)
        .join("+")
    : undefined;

/** An interval in words, or undefined for one that they would not say whole. */
export const intervalIn = (value: Json) => {
  const found = read(value);
  if (found._tag === "None") {
    return;
  }
  const { days_of_month, location, months, times, weekdays, years } =
    found.value;
  const parts = [
    rangesOf(weekdays, dayOf),
    rangesOf(days_of_month, DATE, "days "),
    rangesOf(months, monthOf),
    rangesOf(years, YEAR),
    timesOf(times),
  ];
  // Without one Grafana goes by UTC.
  const zone = (location ?? "") === "" ? "UTC" : (location ?? "");
  if (parts.includes(undefined) || !ZONE.test(zone)) {
    return;
  }
  const said = parts.filter((part) => part !== "");
  return said.length === 0 ? "all the time" : [...said, zone].join(" ");
};
