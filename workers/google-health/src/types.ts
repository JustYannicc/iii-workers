// Google Health's data types as the API names them (kebab-case in paths, camelCase as the payload
// field of a data point), and how each is filtered by day. Every filter here is on civil time, the
// person's own clock, so a day means the day they lived, as the health layer's days do.
// From the discovery documents in discovery/ (revision 20261210), dataPoints.list's `filter`; the
// filters are as the document describes them; Google's live service has not answered them here.

/** How a data type is laid out in time. */
export type Layout = "interval" | "sample" | "daily" | "session";

const LAYOUTS = new Map<string, Layout>(
  Object.entries({
    "active-energy-burned": "interval",
    "active-minutes": "interval",
    "active-zone-minutes": "interval",
    "activity-level": "daily",
    altitude: "interval",
    "basal-energy-burned": "interval",
    "blood-glucose": "sample",
    "body-fat": "sample",
    "core-body-temperature": "sample",
    "daily-heart-rate-variability": "daily",
    "daily-heart-rate-zones": "daily",
    "daily-oxygen-saturation": "daily",
    "daily-respiratory-rate": "daily",
    "daily-resting-heart-rate": "daily",
    "daily-sleep-temperature-derivations": "daily",
    "daily-vo2-max": "daily",
    distance: "interval",
    electrocardiogram: "session",
    exercise: "session",
    floors: "interval",
    "heart-rate": "sample",
    // v4beta only.
    "heart-rate-notification": "interval",
    "heart-rate-variability": "sample",
    height: "sample",
    "hydration-log": "session",
    "irregular-rhythm-notification": "session",
    "menstrual-period": "interval",
    // v4beta only.
    "mindfulness-session": "session",
    moods: "sample",
    "nutrition-log": "session",
    "ovulation-test": "sample",
    "oxygen-saturation": "sample",
    "respiratory-rate-sleep-summary": "sample",
    "run-vo2-max": "sample",
    // v4beta only.
    "running-vertical-oscillation": "sample",
    "sedentary-period": "interval",
    // v4beta only.
    "skin-temperature-sensors": "sample",
    sleep: "session",
    // v4beta only.
    speed: "sample",
    // v4beta only.
    "step-cadence": "sample",
    steps: "interval",
    // v4beta only.
    "stride-length": "sample",
    "swim-lengths-data": "interval",
    symptoms: "sample",
    "time-in-heart-rate-zone": "interval",
    "vo2-max": "sample",
    weight: "sample",
  } as const)
);

/** The data types the API lists, for an input's description. */
export const DATA_TYPES = [...LAYOUTS.keys()];

export const layoutOf = (type: string): Layout | undefined => LAYOUTS.get(type);

/** `heart-rate` → `heartRate`, the data point's payload field. */
export const payloadField = (type: string): string =>
  type.replaceAll(/-(?<next>[a-z0-9])/gu, (_whole, next: string) =>
    next.toUpperCase()
  );

const snake = (type: string) => type.replaceAll("-", "_");

// Sessions other than sleep filter on their civil start; ECG and irregular-rhythm notifications
// take only a physical start time with >=, so no day range is offered for them.
const NO_DAY_FILTER = new Set([
  "electrocardiogram",
  "irregular-rhythm-notification",
]);

// The civil-time field of each layout: the person's own clock.
const CIVIL: Readonly<Record<Layout, string>> = {
  daily: "date",
  interval: "interval.civil_start_time",
  sample: "sample_time.civil_time",
  session: "interval.civil_start_time",
};

/** The field a day range filters on, or undefined for a type that takes none. */
export const dayField = (type: string): string | undefined => {
  const layout = layoutOf(type);
  if (layout === undefined || NO_DAY_FILTER.has(type)) {
    return undefined;
  }
  if (type === "sleep") {
    // A night belongs to the day it ended on, in the health layer as in Google's filter.
    return "sleep.interval.civil_end_time";
  }
  return `${snake(type)}.${CIVIL[layout]}`;
};

/**
 * An AIP-160 filter for days `from` (included) to `before` (excluded), either end open. Undefined
 * when neither end is given.
 */
export const dayFilter = (
  type: string,
  from: string | undefined,
  before: string | undefined
): string | undefined => {
  const name = dayField(type);
  const parts: string[] = [];
  if (from !== undefined) {
    parts.push(`${name} >= "${from}"`);
  }
  if (before !== undefined) {
    parts.push(`${name} < "${before}"`);
  }
  return parts.length === 0 ? undefined : parts.join(" AND ");
};
