import { DateTime, Option } from "effect";

// Only advance a verified local boundary. A UTC millisecond duration from
// the previous day or month cannot predict a clock or month-length change.
export const nextBoundary = (
  at: number,
  cadence: "calendar_day" | "calendar_month",
  timeZone: string | undefined
): number | null => {
  if (timeZone === undefined || timeZone === "") {
    return null;
  }
  const local = DateTime.makeZoned(at, { timeZone });
  if (Option.isNone(local)) {
    return null;
  }
  const unit = cadence === "calendar_day" ? "day" : "month";
  const start = DateTime.startOf(local.value, unit);
  if (DateTime.toEpochMillis(start) !== at) {
    return null;
  }
  const next = DateTime.add(
    start,
    cadence === "calendar_day" ? { days: 1 } : { months: 1 }
  );
  return DateTime.toEpochMillis(next);
};
