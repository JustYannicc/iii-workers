/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: the health layer's pull, and Google Health's own reads under its own
// name. Every function takes `account`, the name of a connected Google account; without it the
// default account is used. Everything here reads; nothing writes to Google Health.
import { Schema } from "effect";
import { reads } from "google-suite";
import { LocalDate, pullContract } from "health/contracts";
import { defineFunction } from "iii-effect/contract";

import { HealthNotSetUp, RateLimited } from "./failures.ts";
import { service } from "./service.ts";
import { DATA_TYPES } from "./types.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { HealthNotSetUp, RateLimited } from "./failures.ts";

/** What any Google Health function can fail with. The first two, and HealthNotSetUp, need a person. */
export const Failure = Schema.Union([
  service.Failure,
  HealthNotSetUp,
  RateLimited,
]);
const { account } = service;

/** The health layer's source: records in its shapes, from a cursor. */
export const pull = pullContract("google-health");

const Text = Schema.NullOr(Schema.String);

// ECG and irregular-rhythm notifications take no day range and sit behind scopes this worker
// does not ask for.
const LISTED = DATA_TYPES.filter(
  (type) =>
    type !== "electrocardiogram" && type !== "irregular-rhythm-notification"
);

const DataType = Schema.Literals(LISTED).annotate({
  description:
    "A Google Health data type as its path names it, such as steps, heart-rate, weight, sleep or exercise. Types outside the worker's three scopes (activity and fitness, health metrics, sleep) answer 403.",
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

/** Where a point came from, as Google Health records it. */
export const PointOrigin = Schema.Struct({
  app: Text.annotate({
    description:
      "The app that wrote it: an Android package or an iOS bundle id.",
  }),
  device: Text.annotate({
    description: "The device's name, such as Fitbit Air.",
  }),
  platform: Text.annotate({
    description:
      "What uploaded it: FITBIT, HEALTH_CONNECT, HEALTH_KIT (copied in from Apple Health by the Google Health iOS app), FIT, GOOGLE_WEB_API and others.",
  }),
  recording_method: Text.annotate({
    description:
      "MANUAL, PASSIVELY_MEASURED, ACTIVELY_MEASURED, DERIVED or UNKNOWN.",
  }),
});

export const DataPoint = Schema.Struct({
  day: Schema.NullOr(LocalDate).annotate({
    description:
      "The person's own day it belongs to: a night's end, a session's start.",
  }),
  id: Text.annotate({
    description:
      "Google's id for the point, where the type has them (sleep, exercise); null for most.",
  }),
  origin: Schema.NullOr(PointOrigin).annotate({
    description: "Null for reconciled points, which merge sources.",
  }),
  values: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description:
      "The point's own fields as Google writes them, camelCase, int64 values as strings: steps' count and interval, weight's weightGrams and sampleTime.",
  }),
});
export type DataPoint = typeof DataPoint.Type;

const Next = Schema.NullOr(Schema.String).annotate({
  description: "Pass as page_token for the next page; null on the last.",
});

const listInput = Schema.Struct({
  account,
  data_type: DataType,
  ...range,
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })).annotate({
      description:
        "Most points in one page, 100 unless given; sleep and exercise at most 25.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
  source_family: Schema.optionalKey(Family),
});

const listOutput = Schema.Struct({
  next_page_token: Next,
  points: Schema.Array(DataPoint),
});

export const identity = defineFunction({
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
  ...reads,
  description:
    "Data points of one type between two days, newest first, each with where it came from and its own fields. Pages with page_token.",
  error: Failure,
  id: "google-health::data-points::list",
  input: listInput,
  output: listOutput,
});

export const reconcilePoints = defineFunction({
  ...reads,
  description:
    "One type's points between two days with overlapping sources merged into one stream, as the Google Health app shows them. Pages with page_token.",
  error: Failure,
  id: "google-health::data-points::reconcile",
  input: listInput,
  output: listOutput,
});

const RollUpType = Schema.Literals([
  "active-energy-burned",
  "active-minutes",
  "active-zone-minutes",
  "activity-level",
  "altitude",
  "body-fat",
  "calories-in-heart-rate-zone",
  "distance",
  "floors",
  "heart-rate",
  "heart-rate-variability-personal-range",
  "resting-heart-rate-personal-range",
  "run-vo2-max",
  "sedentary-period",
  "steps",
  "time-in-heart-rate-zone",
  "total-calories",
  "weight",
]).annotate({
  description:
    "A data type Google rolls up by day, such as steps or total-calories.",
});

export const rollUp = defineFunction({
  ...reads,
  description:
    "A data type added up per day between two days, as Google Health counts it: steps' countSum, total-calories' kcalSum. At most 90 days, 14 for heart-rate, active-minutes, total-calories and calories-in-heart-rate-zone.",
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
  ...reads,
  description:
    "Which platforms, apps and devices wrote points of some types between two days, with how many and the first and last time seen: whether Apple Health data (platform HEALTH_KIT) arrived and how far back it goes. Reads at most the requestsPerPull setting's requests.",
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
