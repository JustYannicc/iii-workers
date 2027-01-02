/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: the health layer's pull, Google Health's own reads under its own name,
// the logs a person makes in the app, which refuse (writes.contracts.ts), and what the API cannot
// do, each refusing with the route (refusals.ts). Every function but the pull takes `account`, the name of
// a connected Google account; without it the default account is used.
import { Schema } from "effect";
import { reads } from "google-suite";
import { LocalDate, pullContract } from "health/contracts";
import { defineFunction } from "iii-effect/contract";

import { Failure } from "./failures.ts";
import { DataPoint, Next, PointOrigin } from "./points.contracts.ts";
import { service } from "./service.ts";
import { DATA_TYPES } from "./types.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { Failure, HealthNotSetUp, RateLimited } from "./failures.ts";
export { DataPoint, PointOrigin } from "./points.contracts.ts";
export { logExercise, logMeasurement, logSleep } from "./writes.contracts.ts";
export {
  logFood,
  logMindfulness,
  logMood,
  logOvulationTest,
  logPeriod,
  logSymptoms,
  logWater,
} from "./logs.contracts.ts";
export {
  exerciseRoute,
  getProfile,
  getSettings,
  listEcg,
  listRhythmNotifications,
  rhythmStatus,
} from "./extras.contracts.ts";
export {
  cardioLoad,
  challenges,
  coaching,
  community,
  deleteAccount,
  deletePoints,
  describeCommunity,
  describeDeleteAccount,
  describeDeletePoints,
  describeSendToFriends,
  describeSharing,
  editPoint,
  exportAll,
  friends,
  goals,
  listFood,
  readiness,
  sendToFriends,
  setDevices,
  setSettings,
  setTimeZone,
  sharing,
  sleepProfile,
  sleepScore,
  snore,
  stress,
  watchChanges,
} from "./refusals.contracts.ts";
const { account } = service;

/** The health layer's source: records in its shapes, from a cursor. */
export const pull = pullContract("google-health");

const Text = Schema.NullOr(Schema.String);

// ECG and irregular-rhythm notifications take no day range: google-health::ecg::list and
// google-health::rhythm-notifications::list read them.
export const LISTED = DATA_TYPES.filter(
  (type) =>
    type !== "electrocardiogram" && type !== "irregular-rhythm-notification"
);

// Google's reconciled points (ReconciledDataPoint) have no field for these: each point stands
// alone, logged by the person or sent by one device, with nothing to merge.
const UNMERGED = new Set([
  "heart-rate-notification",
  "menstrual-period",
  "moods",
  "ovulation-test",
  "symptoms",
]);

/** The data types Google reconciles. */
export const RECONCILED = LISTED.filter((type) => !UNMERGED.has(type));

const DataType = Schema.Literals(LISTED).annotate({
  description:
    "A Google Health data type as its path names it, such as steps, heart-rate, weight, sleep or exercise. Some are read through a service the person turns on by itself: menstrual-period and ovulation-test through google-health-cycle; moods, symptoms and mindfulness-session through google-health-mind; nutrition-log and hydration-log through google-health-nutrition, which reads only what this app logged. Without it connect answers SignInRequired with the link that turns it on. heart-rate-notification, mindfulness-session, running-vertical-oscillation, skin-temperature-sensors, speed, step-cadence and stride-length are only on the API's v4beta, which may change.",
});

const Family = Schema.Literals([
  "all-sources",
  "google-wearables",
  "google-sources",
  "self-sources",
]).annotate({
  description:
    "Which sources: all-sources (the default, Apple Health and Health Connect included), google-wearables (Fitbit and Pixel devices), google-sources (Google's own, manual entries and Health Connect), self-sources (what this app wrote).",
});

const range = {
  from: Schema.optionalKey(
    LocalDate.annotate({
      description: "The first day, in the person's own time.",
    })
  ),
  to: Schema.optionalKey(
    LocalDate.annotate({ description: "The last day, included." })
  ),
};

const pageOf = {
  account,
  ...range,
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })).annotate({
      description:
        "Most points in one page, 100 unless given; sleep and exercise at most 25.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
  source_family: Schema.optionalKey(Family),
};

const listInput = Schema.Struct({ ...pageOf, data_type: DataType });

const listOutput = Schema.Struct({
  next_page_token: Next,
  points: Schema.Array(DataPoint),
});

export const identity = defineFunction({
  title: "Show who you are in Google Health",
  ...reads,
  description:
    "Who the account is in Google Health: its Google Health user id and its old Fitbit user id. Fails with HealthNotSetUp, and the link to set it up, for a Google account without Google Health.",
  error: Failure,
  id: "google-health::identity::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    fitbit_user_id: Text.annotate({
      description: "The legacy Fitbit user id, when there is one.",
    }),
    health_user_id: Text,
  }),
});

export const Device = Schema.Struct({
  battery_level: Schema.NullOr(Schema.Int).annotate({
    description: "Percent.",
  }),
  battery_status: Text,
  features: Schema.Array(Schema.String),
  id: Schema.String,
  last_sync: Text.annotate({ description: "When it last synced, ISO 8601." }),
  type: Text.annotate({ description: "TRACKER or SCALE." }),
  version: Text.annotate({ description: "The model, such as Fitbit Air." }),
});
export type Device = typeof Device.Type;

export const listDevices = defineFunction({
  title: "List trackers and scales",
  ...reads,
  description:
    "The Fitbit trackers and scales paired with the account: model, type, battery and when each last synced.",
  error: Failure,
  id: "google-health::devices::list",
  input: Schema.Struct({
    account,
    page_token: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    devices: Schema.Array(Device),
    next_page_token: Next,
  }),
});

export const listPoints = defineFunction({
  title: "List measurements",
  ...reads,
  description:
    "Data points of one type between two days, newest first, each with where it came from and its own fields. Pages with page_token. Unverified against Google's live service: the day filter follows the discovery document's filter syntax on civil time.",
  error: Failure,
  id: "google-health::data-points::list",
  input: listInput,
  output: listOutput,
});

export const reconcilePoints = defineFunction({
  title: "List measurements without overlaps",
  ...reads,
  description:
    "One type's points between two days with overlapping sources merged into one stream, as the Google Health app shows them. Pages with page_token. Unverified against Google's live service: the day filter follows the discovery document's filter syntax on civil time.",
  error: Failure,
  id: "google-health::data-points::reconcile",
  input: Schema.Struct({
    ...pageOf,
    data_type: Schema.Literals(RECONCILED).annotate({
      description:
        "A Google Health data type Google merges across sources, such as steps, heart-rate, weight, sleep or exercise; not heart-rate-notification, menstrual-period, moods, ovulation-test or symptoms, whose points stand alone: google-health::data-points::list reads them.",
    }),
  }),
  output: listOutput,
});

/** The data types Google rolls up by day, as their paths name them. */
export const ROLL_UP_TYPES = [
  "active-energy-burned",
  "active-minutes",
  "active-zone-minutes",
  "activity-level",
  "altitude",
  "blood-glucose",
  "body-fat",
  "calories-in-heart-rate-zone",
  "core-body-temperature",
  "distance",
  "floors",
  "heart-rate",
  "heart-rate-variability-personal-range",
  "hydration-log",
  "mindfulness-session",
  "nutrition-log",
  "resting-heart-rate-personal-range",
  "run-vo2-max",
  "running-vertical-oscillation",
  "sedentary-period",
  "speed",
  "step-cadence",
  "steps",
  "stride-length",
  "swim-lengths-data",
  "time-in-heart-rate-zone",
  "total-calories",
  "weight",
] as const;

const RollUpType = Schema.Literals(ROLL_UP_TYPES).annotate({
  description:
    "A data type Google rolls up by day, such as steps or total-calories. mindfulness-session, running-vertical-oscillation, speed, step-cadence and stride-length are on the API's v4beta, which may change; hydration-log and nutrition-log go through google-health-nutrition and add up only what this app logged; mindfulness-session goes through google-health-mind.",
});

export const rollUp = defineFunction({
  title: "Show daily totals",
  ...reads,
  description:
    "A data type added up per day between two days, as Google Health counts it: steps' countSum, total-calories' kcalSum. At most 90 days, 14 for heart-rate, active-minutes, total-calories and calories-in-heart-rate-zone. Unverified against Google's live service: the sums' names and units are the discovery document's.",
  error: Failure,
  id: "google-health::daily::roll-up",
  input: Schema.Struct({
    account,
    data_type: RollUpType,
    from: LocalDate.annotate({
      description: "The first day, in the person's own time.",
    }),
    page_token: Schema.optionalKey(Schema.String),
    source_family: Schema.optionalKey(Family),
    to: LocalDate.annotate({ description: "The last day, included." }),
  }),
  output: Schema.Struct({
    days: Schema.Array(
      Schema.Struct({
        date: LocalDate,
        values: Schema.Record(Schema.String, Schema.Unknown).annotate({
          description:
            'Google\'s sums for the day, int64 values as strings, such as { countSum: "8430" }.',
        }),
      })
    ),
    next_page_token: Next,
  }),
});

export const Origin = Schema.Struct({
  ...PointOrigin.fields,
  data_type: Schema.String,
  first: Schema.String.annotate({
    description: "The earliest point's time read, ISO 8601.",
  }),
  last: Schema.String.annotate({
    description: "The latest point's time read, ISO 8601.",
  }),
  points: Schema.Int.annotate({ description: "Points read from it." }),
});
export type Origin = typeof Origin.Type;

export const listOrigins = defineFunction({
  title: "List where measurements come from",
  ...reads,
  description:
    "Which platforms, apps and devices wrote points of some types between two days, with how many and the first and last time seen: whether Apple Health data (platform HEALTH_KIT) arrived and how far back it goes. Reads at most the requestsPerPull setting's requests. Unverified against Google's live service: the day filter follows the discovery document's filter syntax on civil time.",
  error: Failure,
  id: "google-health::origins::list",
  input: Schema.Struct({
    account,
    data_types: Schema.Array(DataType).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(10)
    ),
    ...range,
  }),
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description:
        "Whether every point in the range was read; false when the request limit stopped it, and then stopped says where.",
    }),
    origins: Schema.Array(Origin),
    stopped: Schema.NullOr(
      Schema.Struct({
        data_type: Schema.String,
        read_back_to: Schema.NullOr(LocalDate).annotate({
          description:
            "The oldest day read of it; null when none was. Older days, and the types after it, were not read.",
        }),
      })
    ).annotate({
      description: "Where the request limit stopped it; null when complete.",
    }),
  }),
});
