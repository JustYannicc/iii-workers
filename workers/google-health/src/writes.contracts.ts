// What a person logs by hand in the Google Health app, as functions: a body measurement, a
// workout, a night of sleep. Every log refuses with NotOffered and sends nothing (logs.ts): this
// worker has not run one against a real Google account, and a point it wrote could not be deleted
// here (google-health::data-points::delete refuses). Each still takes what the person would log,
// and writes.ts builds the request it would send, held to the discovery documents. Times carry
// their offset, which Google keeps as where it happened.
import { Schema } from "effect";
import { writes } from "google-suite";
import { NotOffered } from "health/backend";
import { Instant } from "health/contracts";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { service } from "./service.ts";

const { account } = service;

/** Why every log refuses, in its description and in its NotOffered. */
export const LOG_REASON =
  "This worker has not run it against a real Google account, so it writes nothing. A wrong point it wrote could not be deleted here (google-health::data-points::delete refuses), and the pull reads points entered by hand back into the health layer, where a wrong one would stay as a source record.";

/** Where the person goes instead. */
export const LOG_ROUTE = "the Google Health app, where the person logs it";

/** A log's description: what it is for, that it refuses and why, and what its request leaves open. */
export const refusingLog = (does: string, unsettled: string) =>
  `${does} Refuses with NotOffered and sends nothing: ${LOG_REASON} The person logs it in the Google Health app. The request it builds follows the discovery document, which does not settle ${unsettled}.`;

/** What every log answers: nothing, since it refuses. */
export const NoAnswer = Schema.Struct({});

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const At = Instant.annotate({
  description:
    "When, as ISO 8601 with the offset where it happened, such as 2026-12-10T07:00:00+01:00; Google keeps the offset to place it on the person's day.",
});

const Notes = Schema.String.check(Schema.isMaxLength(1000));

/** A data point's own id at Google, as data-points::list gives it: one path segment. */
export const PointId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,200}$/u)
).annotate({
  description:
    "A point's id as google-health::data-points::list gives it, such as the id of a weigh-in, a workout or a night.",
});

export const logMeasurement = defineFunction({
  title: "Log a measurement (not offered)",
  ...writes,
  description: refusingLog(
    "A weigh-in, a body-fat reading or a height, as a person logs one by hand in the Google Health app.",
    "how Google takes the units sent (weightGrams, heightMillimeters, a body-fat percentage)"
  ),
  error: NotOffered,
  id: "google-health::measurements::log",
  input: takesOnly(
    Schema.Struct({
      account,
      at: At,
      notes: optional(Notes, "A note, kept with a weigh-in only."),
      type: Schema.Literals(["weight", "body-fat", "height"]).annotate({
        description: "What was measured.",
      }),
      value: Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
        description:
          "Kilograms for weight (at most 1000), percent for body-fat (at most 100), metres for height (at most 3).",
      }),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

const Whole = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const logExercise = defineFunction({
  title: "Log a workout (not offered)",
  ...writes,
  description: refusingLog(
    "A workout, as a person adds an exercise by hand in the Google Health app: what it was, when, and the totals they know.",
    "how Google takes the totals sent (distanceMillimeters, caloriesKcal, the active duration)"
  ),
  error: NotOffered,
  id: "google-health::exercises::log",
  input: takesOnly(
    Schema.Struct({
      account,
      activity: Schema.String.check(
        Schema.isPattern(/^[A-Z][A-Z0-9_]{1,59}$/u)
      ).annotate({
        description:
          "Google's exercise type: RUNNING, WALKING, BIKING, SWIMMING, STRENGTH_TRAINING, YOGA, HIKING, HIIT, OTHER, and the others in the API's ExerciseType list. Google refuses one it does not know.",
      }),
      active_seconds: optional(
        Whole,
        "Time moving, without pauses; the whole span unless given."
      ),
      distance_metres: optional(Whole, "Distance covered, metres."),
      end: At,
      energy_kcal: optional(Whole, "Energy burned, kilocalories."),
      heart_rate_average: optional(Whole, "Average heart rate, bpm."),
      name: optional(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
        "Its name, kept only for activity OTHER; Google names every other type itself."
      ),
      notes: optional(Notes, "A note."),
      start: At,
      steps: optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        "Steps taken."
      ),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

export const SleepStageIn = Schema.Struct({
  end: Instant,
  stage: Schema.Literals(["awake", "light", "deep", "rem", "asleep"]),
  start: Instant,
});

export const logSleep = defineFunction({
  title: "Log a night of sleep (not offered)",
  ...writes,
  description: refusingLog(
    "A night of sleep, as a person adds one by hand in the Google Health app: when it began and ended, and its stages when known.",
    "how Google takes a night's stages or a night without them"
  ),
  error: NotOffered,
  id: "google-health::sleep::log",
  input: takesOnly(
    Schema.Struct({
      account,
      end: At,
      stages: optional(
        Schema.Array(SleepStageIn).check(Schema.isMaxLength(500)),
        "The night as spans of awake, light, deep and rem, in order and not overlapping; asleep alone when the stages are not known. Left out, the whole night is asleep."
      ),
      start: At,
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});
