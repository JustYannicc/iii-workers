// What a person sees or does in Withings' app that its public API does not give, each as a
// function that refuses, so an agent learns it from one call instead of looking for a way. What
// Withings shows only in its app (scores, a workout's map) fails with NotOffered, naming that app
// as the route, and so does being told of changes, which reach other workers through the health
// layer; what no route reaches (content, sharing, archives, reminders, writes the API does not
// take) fails with NotPossible.
import { Schema } from "effect";
import { LocalDate, NotOffered, NotPossible } from "health/backend";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { account, optional } from "./shared.ts";

const Score = Schema.Struct({
  date: LocalDate,
  score: Schema.Finite,
});

const refuses = (what: string) =>
  `${what} Withings' public API does not give it, so this always fails with NotPossible saying where to see it.`;

const appOnly = (what: string) =>
  `${what} Withings shows it only in its own app and its public API does not give it, so this always fails with NotOffered naming that app as the route.`;

export const healthScore = defineFunction({
  title: "Show the health score (not offered)",
  description: appOnly("The Health Improvement Score Withings' app shows."),
  error: NotOffered,
  id: "withings::health-improvement-score::get",
  input: Schema.Struct({ account }),
  output: Score,
  readOnly: true,
});

export const readiness = defineFunction({
  title: "Show readiness (not offered)",
  description: appOnly("The Readiness score Withings' app shows for a day."),
  error: NotOffered,
  id: "withings::readiness::get",
  input: Schema.Struct({ account, date: optional(LocalDate, "The day.") }),
  output: Score,
  readOnly: true,
});

export const scores = defineFunction({
  title: "List other scores (not offered)",
  description: appOnly(
    "The other scores Withings' app shows (recovery, cardio and the ones it adds), beyond a night's sleep score in withings::sleep::list."
  ),
  error: NotOffered,
  id: "withings::scores::list",
  input: Schema.Struct({ account, date: optional(LocalDate, "The day.") }),
  output: Schema.Struct({
    scores: Schema.Array(
      Schema.Struct({ name: Schema.String, ...Score.fields })
    ),
  }),
  readOnly: true,
});

export const sleepScore = defineFunction({
  title: "Explain the sleep score (not offered)",
  description: appOnly(
    "What a night's sleep score is made of (duration, depth, regularity, interruptions); the score itself is sleep_score in withings::sleep::list."
  ),
  error: NotOffered,
  id: "withings::sleep-score::get",
  input: Schema.Struct({ account, date: LocalDate }),
  output: Schema.Struct({
    parts: Schema.Record(Schema.String, Schema.Finite),
    ...Score.fields,
  }),
  readOnly: true,
});

export const programs = defineFunction({
  title: "List programs (not offered)",
  description: refuses(
    "The programs a person follows in Withings' app, with Withings+."
  ),
  error: NotPossible,
  id: "withings::programs::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ programs: Schema.Array(Schema.String) }),
  readOnly: true,
});

export const coaching = defineFunction({
  title: "List coaching (not offered)",
  description: refuses(
    "The coaching and Withings+ content Withings' app shows a person."
  ),
  error: NotPossible,
  id: "withings::coaching::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ items: Schema.Array(Schema.String) }),
  readOnly: true,
});

export const addMeasure = defineFunction({
  title: "Add a measurement (not offered)",
  description:
    "Adding a weight, blood pressure or other measurement by hand, as Withings' app lets a person do. Withings' public API takes no measurement from an app, so this always fails with NotPossible.",
  error: NotPossible,
  id: "withings::measures::add",
  input: takesOnly(
    Schema.Struct({
      account,
      type: Schema.Int.annotate({ description: "Withings' meastype." }),
      value: Schema.Finite,
    })
  ),
  output: Schema.Struct({ group: Schema.Int }),
  // The person's own record; Withings' API takes no measurement from an app.
  onBehalf: "nobody_else",
  refuses: "Withings' public API takes no measurement from an app.",
});

export const setGoals = defineFunction({
  title: "Set a goal (not offered)",
  description:
    "Setting a steps, sleep or weight goal, as Withings' app lets a person do. Withings' public API only reads goals (withings::goals::get), so this always fails with NotPossible.",
  error: NotPossible,
  id: "withings::goals::set",
  input: takesOnly(
    Schema.Struct({
      account,
      sleep_seconds: optional(Schema.Finite, "Sleep a night."),
      steps: optional(Schema.Finite, "Steps a day."),
      weight_kg: optional(Schema.Finite, "The target weight."),
    })
  ),
  output: Schema.Struct({ changed: Schema.Boolean }),
  // The person's own goals; Withings' API only reads them.
  onBehalf: "nobody_else",
  refuses: "Withings' public API only reads goals.",
});

export const workoutRoute = defineFunction({
  title: "Show a workout's route (not offered)",
  description: appOnly(
    "A workout's route on a map, as Withings' app draws it from the phone's GPS; the workout itself, with its distance, is in withings::workouts::list."
  ),
  error: NotOffered,
  id: "withings::workouts::route",
  input: Schema.Struct({
    account,
    workout: Schema.Int.annotate({
      description: "The workout's id, from withings::workouts::list.",
    }),
  }),
  output: Schema.Struct({
    points: Schema.Array(
      Schema.Struct({
        latitude: Schema.Finite,
        longitude: Schema.Finite,
        time: Schema.Int,
      })
    ),
  }),
  readOnly: true,
});

export const watchChanges = defineFunction({
  title: "Hear of new data at once (not offered)",
  description:
    "Being told the moment Withings' data changes, as Withings' Notify calls an app back. Notify needs an address on the internet for Withings to call, which the engine does not have, so this always fails with NotOffered: changes reach other workers through the health layer, as health::changes::list and the health::on-changed event after each sync.",
  error: NotOffered,
  id: "withings::changes::watch",
  input: takesOnly(Schema.Struct({ account })),
  output: Schema.Struct({ watching: Schema.Boolean }),
  // A callback to this engine; it reaches nobody else, and the engine has no address to call.
  onBehalf: "nobody_else",
  refuses:
    "Withings' Notify needs an address on the internet, which the engine does not have.",
});

/**
 * Sharing with a doctor or a family member reaches another person (`onBehalf: "sends"`), so once
 * a route exists it runs only on the person's approval of exactly that call. No route does today:
 * it refuses first (`refuses`), and keeps its describe line for when one does.
 */
export const share = defineFunction({
  title: "Share your data (not offered)",
  approvalDescribe: describeId({ id: "withings::shares::create" }),
  description:
    "Sharing a person's Withings data with a doctor or a family member, as Withings' app lets a person do. Withings' public API shares nothing with anyone, so this always fails with NotPossible saying where a person does it.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "withings::shares::create",
  input: takesOnly(Schema.Struct({ account })),
  onBehalf: "sends",
  output: Schema.Struct({ shared: Schema.Boolean }),
  refuses:
    "Withings' public API shares nothing with anyone: an app reaches only what the person's own sign-in grants it.",
});

/** What the person approving a share would read; approval-gate calls it. It changes nothing. */
export const describeShare = describeContract(share);

export const exportData = defineFunction({
  title: "Export all your data (not offered)",
  description:
    "An archive of everything in a Withings account, as Withings' app makes one. Withings' public API makes no archive, so this always fails with NotPossible; the data an archive holds is read through this worker's reads.",
  error: NotPossible,
  id: "withings::data-export::create",
  input: takesOnly(Schema.Struct({ account })),
  // Making an archive of the person's own account writes it, for nobody else; it cannot yet.
  onBehalf: "nobody_else",
  output: Schema.Struct({ ready: Schema.Boolean }),
  refuses: "Withings' public API makes no archive of an account.",
});

export const setReminders = defineFunction({
  title: "Set a reminder (not offered)",
  description:
    "Setting the reminders Withings' app sends (to weigh in, to go to bed, to measure blood pressure). Withings' public API neither reads nor sets them, so this always fails with NotPossible.",
  error: NotPossible,
  id: "withings::reminders::set",
  input: takesOnly(Schema.Struct({ account })),
  output: Schema.Struct({ changed: Schema.Boolean }),
  // Reminders to the person themselves, on their own account; Withings' API has none.
  onBehalf: "nobody_else",
  refuses: "Withings' public API neither reads nor sets reminders.",
});
