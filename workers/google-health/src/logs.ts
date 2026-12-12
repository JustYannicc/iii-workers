// The logs: every one refuses with NotOffered, its reason and the Google Health app as its route,
// and sends nothing (writes.contracts.ts says why). The request each would send is built here and
// in writes.ts, never sent, and tests/discovery.test.ts holds it to the discovery documents. The
// wide event gets the function's id, never a value or a time.
import type { NotOffered } from "health/backend";
import type { FunctionSpec } from "iii-effect/contract";

import {
  logFood,
  logMindfulness,
  logMood,
  logOvulationTest,
  logPeriod,
  logSymptoms,
  logWater,
} from "./logs.contracts.ts";
import { refuse } from "./refusals.ts";
import {
  LOG_REASON,
  LOG_ROUTE,
  logExercise,
  logMeasurement,
  logSleep,
} from "./writes.contracts.ts";
import {
  exerciseRequest,
  interval,
  measurementRequest,
  requestOf,
  sampleTime,
  sleepRequest,
} from "./writes.ts";

/** A food or a drink is a moment, logged as an interval that starts and ends there. */
const moment = (at: string) => interval(at, at);

interface NutritionLog {
  readonly foodDisplayName: string;
  readonly interval: ReturnType<typeof moment>;
  energy?: { readonly kcal: number };
  mealType?: string;
  nutrients?: readonly {
    readonly nutrient: string;
    readonly quantity: { readonly grams: number };
  }[];
  totalCarbohydrate?: { readonly grams: number };
  totalFat?: { readonly grams: number };
}

/** Anonymous food, as Google calls it: a name and the values given, no food from its database. */
const foodRequest = (input: typeof logFood.input.Type) => {
  const log: NutritionLog = {
    foodDisplayName: input.name,
    interval: moment(input.at),
  };
  if (input.energy_kcal !== undefined) {
    log.energy = { kcal: input.energy_kcal };
  }
  if (input.meal !== undefined) {
    log.mealType = input.meal;
  }
  if (input.carbohydrate_grams !== undefined) {
    log.totalCarbohydrate = { grams: input.carbohydrate_grams };
  }
  if (input.fat_grams !== undefined) {
    log.totalFat = { grams: input.fat_grams };
  }
  if (input.nutrients !== undefined) {
    log.nutrients = input.nutrients.map((each) => ({
      nutrient: each.nutrient,
      quantity: { grams: each.grams },
    }));
  }
  return requestOf("nutrition-log", { nutritionLog: log });
};

const waterRequest = (input: typeof logWater.input.Type) =>
  requestOf("hydration-log", {
    hydrationLog: {
      amountConsumed: { milliliters: input.millilitres },
      interval: moment(input.at),
    },
  });

interface Period {
  readonly interval: ReturnType<typeof interval>;
  notes?: string;
}

const periodRequest = (input: typeof logPeriod.input.Type) => {
  const menstrualPeriod: Period = {
    interval: interval(input.start, input.end),
  };
  if (input.notes !== undefined) {
    menstrualPeriod.notes = input.notes;
  }
  return requestOf("menstrual-period", { menstrualPeriod });
};

interface OvulationTest {
  readonly result: string;
  readonly sampleTime: ReturnType<typeof sampleTime>;
  testType?: string;
}

const ovulationTestRequest = (input: typeof logOvulationTest.input.Type) => {
  const ovulationTest: OvulationTest = {
    result: input.result,
    sampleTime: sampleTime(input.at),
  };
  if (input.test_type !== undefined) {
    ovulationTest.testType = input.test_type;
  }
  return requestOf("ovulation-test", { ovulationTest });
};

interface Moods {
  readonly moods: readonly string[];
  readonly sampleTime: ReturnType<typeof sampleTime>;
  valences?: readonly string[];
}

const moodRequest = (input: typeof logMood.input.Type) => {
  const moods: Moods = {
    moods: input.moods,
    sampleTime: sampleTime(input.at),
  };
  if (input.valence !== undefined) {
    moods.valences = [input.valence];
  }
  return requestOf("moods", { moods });
};

const symptomsRequest = (input: typeof logSymptoms.input.Type) =>
  requestOf("symptoms", {
    symptoms: { sampleTime: sampleTime(input.at), symptoms: input.symptoms },
  });

const mindfulnessRequest = (input: typeof logMindfulness.input.Type) =>
  requestOf("mindfulness-session", {
    mindfulnessSession: { interval: interval(input.start, input.end) },
  });

/** The request each log would send, by what it logs. */
export const logRequest = {
  exercise: exerciseRequest,
  food: foodRequest,
  measurement: measurementRequest,
  mindfulness: mindfulnessRequest,
  mood: moodRequest,
  ovulationTest: ovulationTestRequest,
  period: periodRequest,
  sleep: sleepRequest,
  symptoms: symptomsRequest,
  water: waterRequest,
} as const;

/** A log's refusal: what the person would log, and the reason and route every log shares. */
const refuseLog = <I, O>(
  contract: FunctionSpec<I, O, NotOffered>,
  capability: string
) =>
  refuse(contract, {
    capability,
    id: contract.id,
    reason: LOG_REASON,
    route: LOG_ROUTE,
  });

export const logsLive = [
  refuseLog(
    logMeasurement,
    "logging a weigh-in, a body-fat reading or a height"
  ),
  refuseLog(logExercise, "logging a workout"),
  refuseLog(logSleep, "logging a night of sleep"),
  refuseLog(logFood, "logging food"),
  refuseLog(logWater, "logging water"),
  refuseLog(logPeriod, "logging a period"),
  refuseLog(logOvulationTest, "logging an ovulation test"),
  refuseLog(logMood, "logging a mood"),
  refuseLog(logSymptoms, "logging symptoms"),
  refuseLog(logMindfulness, "logging a mindfulness session"),
] as const;
