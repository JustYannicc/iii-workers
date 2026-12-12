// The request a log would send, built and never sent: every log refuses (logs.ts). A request is a
// data type and the body of its create, in the shape of the API's DataPoint: the type's one payload
// field and a source entered by hand. tests/discovery.test.ts holds each to the discovery
// documents. Here the measurements, workouts and nights, and the times every log is written in;
// logs.ts builds the rest.
import type {
  logExercise,
  logMeasurement,
  logSleep,
  SleepStageIn,
} from "./writes.contracts.ts";

/** Google's offset, in seconds with an `s`, of an instant written with `Z` or `±hh:mm`. */
export const offsetOf = (instant: string) => {
  const match = /(?<sign>[+-])(?<hours>\d{2}):(?<minutes>\d{2})$/u.exec(
    instant
  );
  if (match?.groups === undefined) {
    return "0s";
  }
  const { hours, minutes, sign } = match.groups;
  const seconds = (Number(hours) * 60 + Number(minutes)) * 60;
  return `${sign === "-" && seconds > 0 ? "-" : ""}${seconds}s`;
};

/** The instant in UTC, as Google takes a physical time. */
const utc = (instant: string) => new Date(instant).toISOString();

export const interval = (start: string, end: string) => ({
  endTime: utc(end),
  endUtcOffset: offsetOf(end),
  startTime: utc(start),
  startUtcOffset: offsetOf(start),
});

export const sampleTime = (at: string) => ({
  physicalTime: utc(at),
  utcOffset: offsetOf(at),
});

/** Every point a log would write is entered by a person, as in the app. */
const MANUAL = { recordingMethod: "MANUAL" } as const;

/** What a log would create: the data type, and the body of its create. */
export interface LogRequest<P extends object = object> {
  readonly type: string;
  readonly body: { readonly dataSource: typeof MANUAL } & P;
}

/** A create of one point of `type`, entered by hand. */
export const requestOf = <P extends object>(
  type: string,
  payload: P
): LogRequest<P> => ({ body: { dataSource: MANUAL, ...payload }, type });

interface Weighing {
  readonly sampleTime: ReturnType<typeof sampleTime>;
  readonly weightGrams: number;
  notes?: string;
}

/** A weigh-in in grams, a body-fat percentage, or a height in millimetres. */
export const measurementRequest = (input: typeof logMeasurement.input.Type) => {
  const at = sampleTime(input.at);
  if (input.type === "weight") {
    const weight: Weighing = {
      sampleTime: at,
      weightGrams: Math.round(input.value * 1000),
    };
    if (input.notes !== undefined) {
      weight.notes = input.notes;
    }
    return requestOf("weight", { weight });
  }
  if (input.type === "body-fat") {
    return requestOf("body-fat", {
      bodyFat: { percentage: input.value, sampleTime: at },
    });
  }
  return requestOf("height", {
    height: {
      heightMillimeters: String(Math.round(input.value * 1000)),
      sampleTime: at,
    },
  });
};

const seconds = (start: string, end: string) =>
  Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));

/** The workout's metrics Google takes, each only when given. */
interface Metrics {
  caloriesKcal?: number;
  distanceMillimeters?: number;
  steps?: string;
  averageHeartRateBeatsPerMinute?: string;
}

const metricsOf = (input: typeof logExercise.input.Type) => {
  const metrics: Metrics = {};
  if (input.energy_kcal !== undefined) {
    metrics.caloriesKcal = input.energy_kcal;
  }
  if (input.distance_metres !== undefined) {
    metrics.distanceMillimeters = input.distance_metres * 1000;
  }
  if (input.steps !== undefined) {
    metrics.steps = String(input.steps);
  }
  if (input.heart_rate_average !== undefined) {
    metrics.averageHeartRateBeatsPerMinute = String(
      Math.round(input.heart_rate_average)
    );
  }
  return metrics;
};

interface Exercise {
  readonly activeDuration: string;
  readonly displayName: string;
  readonly exerciseType: string;
  readonly interval: ReturnType<typeof interval>;
  readonly metricsSummary: Metrics;
  notes?: string;
}

/** A workout with its interval at both offsets and its totals in Google's units. */
export const exerciseRequest = (input: typeof logExercise.input.Type) => {
  const exercise: Exercise = {
    activeDuration: `${input.active_seconds ?? seconds(input.start, input.end)}s`,
    // Google names every type but OTHER itself.
    displayName: input.name ?? input.activity,
    exerciseType: input.activity,
    interval: interval(input.start, input.end),
    metricsSummary: metricsOf(input),
  };
  if (input.notes !== undefined) {
    exercise.notes = input.notes;
  }
  return requestOf("exercise", { exercise });
};

const stageOf = (span: typeof SleepStageIn.Type) => ({
  ...interval(span.start, span.end),
  type: span.stage.toUpperCase(),
});

/** A night with its stages, or as one asleep span without them. */
export const sleepRequest = (input: typeof logSleep.input.Type) => {
  const stages = input.stages ?? [
    { end: input.end, stage: "asleep" as const, start: input.start },
  ];
  const staged = stages.some((span) => span.stage !== "asleep");
  return requestOf("sleep", {
    sleep: {
      interval: interval(input.start, input.end),
      stages: stages.map(stageOf),
      type: staged ? ("STAGES" as const) : ("CLASSIC" as const),
    },
  });
};
