// The person's goals, and their answer to whether a weigh-in the scale could not attribute is
// theirs: the one change Withings' public API lets an app make in their name.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { Getgoals } from "./answers.ts";
import { ask, CONFIRMUSER, GETGOALS } from "./api.ts";
import { confirmMeasures, getGoals } from "./contracts.ts";
import { decodeMeasure } from "./mapping.ts";
import { noted, present } from "./shared.ts";

export const getGoalsLive = implement(getGoals, ({ account }) =>
  Effect.gen(function* reading() {
    const { goals } = yield* ask(account, GETGOALS, {}, Getgoals);
    yield* noted(GETGOALS, 1);
    return present({
      sleep_seconds: goals.sleep,
      steps: goals.steps,
      weight_kg:
        goals.weight === null || goals.weight === undefined
          ? undefined
          : decodeMeasure(goals.weight.value, goals.weight.unit),
    });
  })
);

export const confirmMeasuresLive = implement(
  confirmMeasures,
  ({ account, group, theirs }) =>
    Effect.gen(function* confirming() {
      yield* ask(
        account,
        CONFIRMUSER,
        { grpid: group, is_confirmed: theirs },
        Schema.Unknown
      );
      // Which group and the person's answer stay off the wide event, as every value does.
      yield* noted(CONFIRMUSER, 1);
      return { group, theirs };
    })
);
