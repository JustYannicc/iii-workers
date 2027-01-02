// What a person logs in the Google Health app beyond measurements, workouts and nights: food and
// water, a period or an ovulation test, a mood or symptoms, a mindfulness session. Each refuses
// with NotOffered and sends nothing, for the reason writes.contracts.ts gives; logs.ts builds the
// request each would send, in the v4 DataPoint's shape (v4beta's for a mindfulness session) as the
// discovery document (revision 20261210) gives it.
import { Schema } from "effect";
import { writes } from "google-suite";
import { NotOffered } from "health/backend";
import { Instant } from "health/contracts";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { service } from "./service.ts";
import { LOG_REASON, NoAnswer, refusingLog } from "./writes.contracts.ts";

const { account } = service;

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const At = Instant.annotate({
  description:
    "When, as ISO 8601 with the offset where it happened, such as 2026-12-10T07:00:00+01:00.",
});

const Grams = Schema.Finite.check(
  Schema.isBetween({ maximum: 100_000, minimum: 0 })
);

const NUTRIENTS = [
  "BIOTIN",
  "CAFFEINE",
  "CALCIUM",
  "CHLORIDE",
  "CARBOHYDRATES",
  "CHOLESTEROL",
  "CHROMIUM",
  "COPPER",
  "DIETARY_FIBER",
  "FOLIC_ACID",
  "IODINE",
  "IRON",
  "MAGNESIUM",
  "MANGANESE",
  "MOLYBDENUM",
  "MONOUNSATURATED_FAT",
  "NIACIN",
  "PANTOTHENIC_ACID",
  "PHOSPHORUS",
  "POLYUNSATURATED_FAT",
  "POTASSIUM",
  "PROTEIN",
  "RIBOFLAVIN",
  "SATURATED_FAT",
  "SELENIUM",
  "SODIUM",
  "SUGAR",
  "THIAMIN",
  "TRANS_FAT",
  "UNSATURATED_FAT",
  "VITAMIN_A",
  "VITAMIN_B12",
  "VITAMIN_B6",
  "VITAMIN_C",
  "VITAMIN_D",
  "VITAMIN_E",
  "VITAMIN_K",
  "ZINC",
  "FOLATE",
] as const;

export const logFood = defineFunction({
  title: "Log food (not offered)",
  ...writes,
  description: refusingLog(
    "Something eaten, as a person logs food by hand in the Google Health app: its name, the meal, and the energy and nutrients they know.",
    "how Google takes the energy and grams sent, or a food with no food from its database"
  ),
  error: NotOffered,
  id: "google-health::food::log",
  input: takesOnly(
    Schema.Struct({
      account,
      at: At,
      carbohydrate_grams: optional(Grams, "Total carbohydrate, grams."),
      energy_kcal: optional(Grams, "Energy, kilocalories."),
      fat_grams: optional(Grams, "Total fat, grams."),
      meal: optional(
        Schema.Literals([
          "BEFORE_BREAKFAST",
          "BREAKFAST",
          "BEFORE_LUNCH",
          "LUNCH",
          "BEFORE_DINNER",
          "DINNER",
          "AFTER_DINNER",
          "SNACK",
          "ANYTIME",
        ]),
        "Which meal."
      ),
      name: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(200)
      ).annotate({ description: "What was eaten, such as Porridge." }),
      nutrients: optional(
        Schema.Array(
          Schema.Struct({
            grams: Grams,
            nutrient: Schema.Literals(NUTRIENTS),
          })
        ).check(Schema.isMaxLength(NUTRIENTS.length)),
        "Other nutrients, each in grams: PROTEIN, SUGAR, DIETARY_FIBER, SODIUM and the rest of Google's list."
      ),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

export const logWater = defineFunction({
  title: "Log water (not offered)",
  ...writes,
  description: refusingLog(
    "Something drunk, as a person logs water in the Google Health app.",
    "how Google takes the millilitres sent"
  ),
  error: NotOffered,
  id: "google-health::water::log",
  input: takesOnly(
    Schema.Struct({
      account,
      at: At,
      millilitres: Schema.Finite.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({ description: "How much, millilitres." }),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

export const logPeriod = defineFunction({
  title: "Log a period (not offered)",
  ...writes,
  description: refusingLog(
    "A period in Google Health's cycle tracking, from its first day to its last.",
    "how Google places a period's interval on the person's days"
  ),
  error: NotOffered,
  id: "google-health::periods::log",
  input: takesOnly(
    Schema.Struct({
      account,
      end: At.annotate({
        description: "When it ended, ISO 8601 with its offset.",
      }),
      notes: optional(Schema.String.check(Schema.isMaxLength(1000)), "A note."),
      start: At.annotate({
        description: "When it began, ISO 8601 with its offset.",
      }),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

export const logOvulationTest = defineFunction({
  title: "Log an ovulation test (not offered)",
  ...writes,
  description: refusingLog(
    "An ovulation test's result in Google Health's cycle tracking.",
    "how Google takes a test logged by hand"
  ),
  error: NotOffered,
  id: "google-health::ovulation-tests::log",
  input: takesOnly(
    Schema.Struct({
      account,
      at: At,
      result: Schema.Literals([
        "NEGATIVE",
        "LUTEINIZING_HORMONE_SURGE",
        "ESTROGEN_SURGE",
        "POSITIVE",
        "INDETERMINATE",
        "OWN_METHOD",
      ]).annotate({ description: "What the test showed." }),
      test_type: optional(
        Schema.Literals(["STRIP", "DIGITAL", "OWN_METHOD"]),
        "The kind of test."
      ),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

const Names = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]{1,40}$/u));

export const logMood = defineFunction({
  title: "Log a mood (not offered)",
  ...writes,
  description: refusingLog(
    "How a person feels, as they log a mood in the Google Health app.",
    "how Google takes several moods and a valence in one point"
  ),
  error: NotOffered,
  id: "google-health::moods::log",
  input: takesOnly(
    Schema.Struct({
      account,
      at: At,
      moods: Schema.Array(Names)
        .check(Schema.isMinLength(1), Schema.isMaxLength(20))
        .annotate({
          description:
            "Google's mood names: HAPPY, CALM, CONTENT, GRATEFUL, STRESSED, ANXIOUS, SAD, FATIGUED, and the others in the API's Moods list. Google refuses one it does not know.",
        }),
      valence: optional(
        Schema.Literals(["UNPLEASANT", "BASELINE", "PLEASANT"]),
        "How it felt overall."
      ),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

export const logSymptoms = defineFunction({
  title: "Log symptoms (not offered)",
  ...writes,
  description: refusingLog(
    "Symptoms, as a person logs them in the Google Health app.",
    "how Google takes several symptoms in one point"
  ),
  error: NotOffered,
  id: "google-health::symptoms::log",
  input: takesOnly(
    Schema.Struct({
      account,
      at: At,
      symptoms: Schema.Array(Names)
        .check(Schema.isMinLength(1), Schema.isMaxLength(20))
        .annotate({
          description:
            "Google's symptom names: HEADACHE, CRAMPS, FATIGUE, NAUSEA, COUGH, FEVER, BACK_PAIN, INSOMNIA, and the others in the API's Symptoms list. Google refuses one it does not know.",
        }),
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});

export const logMindfulness = defineFunction({
  title: "Log a meditation (not offered)",
  ...writes,
  description: refusingLog(
    "A mindfulness session, such as a meditation, which Google has only in the API's v4beta.",
    "how v4beta takes a session logged by hand"
  ),
  error: NotOffered,
  id: "google-health::mindfulness::log",
  input: takesOnly(
    Schema.Struct({
      account,
      end: At,
      start: At,
    })
  ),
  onBehalf: "nobody_else",
  refuses: LOG_REASON,
  output: NoAnswer,
});
