// What Withings' public API does not give. What Withings shows only in its own app fails with
// NotOffered, naming that app as the route, and so does being told of changes, which the health
// layer carries; what no route reaches fails with NotPossible, saying where a person does it
// instead. Nothing is asked of Withings or connect.
import { Effect } from "effect";
import { NotOffered, NotPossible } from "health/backend";
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  addMeasure,
  coaching,
  describeShare,
  exportData,
  healthScore,
  programs,
  readiness,
  scores,
  setGoals,
  setReminders,
  share,
  sleepScore,
  watchChanges,
  workoutRoute,
} from "./contracts.ts";

/** Why Withings' scores are not readable here. */
const APP_ONLY =
  "Withings computes it and shows it in its own app, and its public API (developer.withings.com) has no endpoint for it.";

/** Where a person sees a score, and the only way in for a machine, which Withings does not open. */
const APP_ROUTE =
  "Withings' own app, where the person sees it; a machine reads it only through the app's own signed-in session, which is not a public API and which connect does not hold";

const appOnly = (capability: string, also = "") =>
  Effect.fail(
    new NotOffered({
      capability,
      provider: "withings",
      reason: also === "" ? APP_ONLY : `${APP_ONLY} ${also}`,
      route: APP_ROUTE,
    })
  );

const refuse = (reason: string, route: string) =>
  Effect.fail(new NotPossible({ reason, route }));

/** What no route reaches, as the failure a refusing write answers. */
const notPossible = (reason: string, route: string) =>
  new NotPossible({ reason, route });

export const healthScoreLive = implement(healthScore, () =>
  appOnly("the Health Improvement Score")
);

export const readinessLive = implement(readiness, () =>
  appOnly("the readiness score")
);

export const scoresLive = implement(scores, () =>
  appOnly(
    "the scores other than a night's sleep score",
    "The sleep score is sleep_score in withings::sleep::list."
  )
);

export const sleepScoreLive = implement(sleepScore, () =>
  appOnly(
    "the parts of a sleep score",
    "The score itself, and the durations, wake-ups and latency it weighs, are in withings::sleep::list."
  )
);

export const programsLive = implement(programs, () =>
  refuse(
    "Programs are content Withings' app delivers with Withings+, not data: its public API has nothing to read for them.",
    "Withings' own app, under Withings+."
  )
);

export const coachingLive = implement(coaching, () =>
  refuse(
    "Coaching is content Withings' app delivers with Withings+, not data: its public API has nothing to read for it.",
    "Withings' own app, under Withings+."
  )
);

export const addMeasureLive = implement(
  addMeasure,
  refusing(addMeasure, () =>
    notPossible(
      "Withings' public API takes no measurement from an app: a measurement comes from a Withings device or is typed into Withings' own app.",
      "Withings' own app: add a measurement by hand there. Other sources reach the health layer through health::ingest."
    )
  )
);

export const setGoalsLive = implement(
  setGoals,
  refusing(setGoals, () =>
    notPossible(
      "Withings' public API only reads goals (withings::goals::get); none can be set from an app.",
      "Withings' own app, in the goals settings."
    )
  )
);

export const workoutRouteLive = implement(workoutRoute, () =>
  appOnly(
    "the route of a workout",
    "Withings' app draws it from the phone's GPS; the workout, with its distance, is in withings::workouts::list."
  )
);

export const watchChangesLive = implement(
  watchChanges,
  refusing(
    watchChanges,
    () =>
      new NotOffered({
        capability: "being told when Withings' data changes",
        provider: "withings",
        reason:
          "Withings' Notify calls back an address on the internet that the app registers with its own secret; the engine has no such address for it, and connect does not sign with the app's secret.",
        route:
          "the health layer: after each health::sync, health::changes::list lists what changed and health::on-changed tells the workers that observe it",
      })
  )
);

export const shareLive = implement(
  share,
  refusing(
    share,
    () =>
      new NotPossible({
        reason:
          "Withings' public API shares nothing with anyone: an app reaches only what the person's own sign-in grants it.",
        route:
          "Withings' own app, where a person shares their data with a doctor or a family member.",
      })
  )
);

/** What a share would do, in one line, for the person deciding: which account, with whom. */
export const describeShareLive = implementDescription(
  describeShare,
  ({ account }: typeof share.input.Type) =>
    `Share the Withings data of ${account === undefined ? "the default account" : `account ${account}`} with a doctor or a family member`
);

export const exportDataLive = implement(
  exportData,
  refusing(
    exportData,
    () =>
      new NotPossible({
        reason:
          "Withings' public API makes no archive of an account; the data an archive holds is read through withings::measures::list, withings::sleep::list, withings::activity::list, withings::workouts::list and withings::heart::list.",
        route:
          "Withings' own app, in its settings, where a person downloads their data.",
      })
  )
);

export const setRemindersLive = implement(
  setReminders,
  refusing(setReminders, () =>
    notPossible(
      "Withings' public API neither reads nor sets the reminders its app sends.",
      "Withings' own app, in its settings."
    )
  )
);
