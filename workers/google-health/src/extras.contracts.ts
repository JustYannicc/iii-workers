// Google Health's reads beyond data points by day: ECG readings and irregular-rhythm notifications
// (google-health-heart-rhythm), a workout's route (google-health-location), which it writes into
// iii's storage worker and so is a write of the engine's own storage, the account's settings
// (the everyday service) and its profile (google-health-profile). Each goes through the service
// whose scopes reach it; a service not turned on fails with connect's SignInRequired and the link
// that turns it on.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { Instant, LocalDate } from "health/contracts";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { Failure, RouteTooLarge } from "./failures.ts";
import { DataPoint, Next } from "./points.contracts.ts";
import { heartRhythm, location, profile, service } from "./service.ts";
import { PointId } from "./writes.contracts.ts";

const Text = Schema.NullOr(Schema.String);

const paging = {
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 25, minimum: 1 })).annotate({
      description: "Most in one page, 10 unless given.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
};

export const listEcg = defineFunction({
  title: "List ECGs",
  ...reads,
  description:
    "ECG readings taken on a Fitbit or Pixel Watch, newest first: the result Google classified (NORMAL_SINUS_RHYTHM, ATRIAL_FIBRILLATION, INCONCLUSIVE…), the average heart rate and the waveform. Needs google-health-heart-rhythm turned on for the account. Pages with page_token.",
  error: Failure,
  id: "google-health::ecg::list",
  input: Schema.Struct({
    account: heartRhythm.account,
    ...paging,
    since: Schema.optionalKey(
      Instant.annotate({
        description:
          "Only readings that began at or after this instant; Google filters ECG by start time alone.",
      })
    ),
  }),
  output: Schema.Struct({
    next_page_token: Next,
    readings: Schema.Array(DataPoint),
  }),
});

export const listRhythmNotifications = defineFunction({
  title: "List irregular rhythm alerts",
  ...reads,
  description:
    "Irregular-rhythm notifications, the watch's alerts of a possible sign of atrial fibrillation, newest first, with the windows of heart rhythm they were found in. Needs google-health-heart-rhythm turned on for the account. Pages with page_token.",
  error: Failure,
  id: "google-health::rhythm-notifications::list",
  input: Schema.Struct({ account: heartRhythm.account, ...paging }),
  output: Schema.Struct({
    next_page_token: Next,
    notifications: Schema.Array(DataPoint),
  }),
});

export const rhythmStatus = defineFunction({
  title: "Check irregular rhythm alerts",
  ...reads,
  description:
    "Whether the person set up irregular-rhythm notifications and has their heart rhythm checked, and when data that can be checked last arrived. Needs google-health-heart-rhythm turned on for the account.",
  error: Failure,
  id: "google-health::rhythm-notifications::status",
  input: Schema.Struct({ account: heartRhythm.account }),
  output: Schema.Struct({
    enrolled: Schema.NullOr(Schema.Boolean).annotate({
      description: "Whether their data is being checked for alerts.",
    }),
    last_update: Text.annotate({
      description: "When data that can be checked last synced, ISO 8601.",
    }),
    onboarded: Schema.NullOr(Schema.Boolean).annotate({
      description: "Whether they set the feature up.",
    }),
  }),
});

export const exerciseRoute = defineFunction({
  title: "Get a workout's route",
  ...writes,
  description:
    "A workout's route as Google's TCX export, the GPS track point by point, put into iii's storage worker: the answer says where (bucket and key, read with storage::getObject or a link from storage::presignUrl) and how many trackpoints it holds, never the positions. It writes a new object into the bucket the worker's environment names (GOOGLE_HEALTH_ROUTE_BUCKET, google-health unless set) at a random key; it stays there until someone deletes it, and whoever can read the bucket can read it. A route over 10 MiB fails with RouteTooLarge and nothing is kept. Needs google-health-location turned on for the account. Unverified against Google's live service: that the export answers JSON holding the document in tcxData, as the discovery document describes it.",
  error: Schema.Union([Failure, RouteTooLarge]),
  id: "google-health::exercises::route",
  input: takesOnly(
    Schema.Struct({
      account: location.account,
      id: PointId.annotate({
        description:
          "The workout's id, as google-health::data-points::list gives it for exercise.",
      }),
      partial: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Keep the points that have no GPS position too; false unless given, and then they are left out.",
        })
      ),
    })
  ),
  output: Schema.Struct({
    bucket: Schema.String.annotate({
      description: "The storage worker's bucket the route is in.",
    }),
    key: Schema.String.annotate({
      description:
        "The route's key in the bucket, routes/<random uuid>.tcx: the TCX document, XML, as Google exported it.",
    }),
    trackpoints: Schema.Int.annotate({
      description: "How many Trackpoint elements it holds.",
    }),
  }),
  // An object in the engine's own storage; it reaches nobody else.
  onBehalf: "nobody_else",
});

const Unit = Text.annotate({
  description: "Google's unit name, such as WEIGHT_UNIT_KILOGRAMS.",
});

export const getSettings = defineFunction({
  title: "Show your settings",
  ...reads,
  description:
    "The account's Google Health settings: the units it shows, its time zone and language, and how stride length is set.",
  error: Failure,
  id: "google-health::settings::get",
  input: Schema.Struct({ account: service.account }),
  output: Schema.Struct({
    distance_unit: Unit,
    glucose_unit: Unit,
    height_unit: Unit,
    language: Text,
    running_stride: Text.annotate({
      description: "STRIDE_LENGTH_TYPE_DEFAULT, _MANUAL or _AUTO.",
    }),
    swim_unit: Unit,
    temperature_unit: Unit,
    time_zone: Text.annotate({
      description: "An IANA zone, such as Europe/London.",
    }),
    walking_stride: Text,
    water_unit: Unit,
    weight_unit: Unit,
  }),
});

const Mm = Schema.NullOr(Schema.Int).annotate({ description: "Millimetres." });

export const getProfile = defineFunction({
  title: "Show your profile",
  ...reads,
  description:
    "The account's Google Health profile: age, the day it joined, and the stride lengths distance is counted with, set by the person and worked out by Google. Needs google-health-profile turned on for the account.",
  error: Failure,
  id: "google-health::profile::get",
  input: Schema.Struct({ account: profile.account }),
  output: Schema.Struct({
    age: Schema.NullOr(Schema.Int),
    member_since: Schema.NullOr(LocalDate),
    running_stride_auto_mm: Mm,
    running_stride_mm: Mm,
    walking_stride_auto_mm: Mm,
    walking_stride_mm: Mm,
  }),
});
