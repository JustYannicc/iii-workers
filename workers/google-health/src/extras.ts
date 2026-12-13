// The reads of extras.contracts.ts, each through the service whose scopes reach it; a route goes
// into iii's storage worker (storage.ts). The wide event gets counts, never a reading, a position,
// a unit or an age.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  exerciseRoute,
  getProfile,
  getSettings,
  listEcg,
  listRhythmNotifications,
  rhythmStatus,
} from "./extras.contracts.ts";
import { ask, listPoints } from "./google.ts";
import { dateOf, numberAt, objectAt, textAt } from "./points.ts";
import type { Json } from "./points.ts";
import { pointOf } from "./reads.ts";
import { heartRhythm, location, profile, service } from "./service.ts";
import type { HealthService } from "./service.ts";
import { keepRoute, routeBucket, routeKey } from "./storage.ts";

/** One page of a type that takes no day range, through the heart-rhythm service. */
const pageOf = (
  type: string,
  input: {
    readonly account?: string | undefined;
    readonly limit?: number | undefined;
    readonly page_token?: string | undefined;
  },
  filter: string | undefined
) =>
  Effect.gen(function* page() {
    const log = yield* EvlogLogger;
    const read = yield* listPoints({
      account: input.account,
      filter,
      pageSize: input.limit ?? 10,
      pageToken: input.page_token,
      type,
    });
    log.set({ points: { count: read.points.length, type } });
    return {
      next: read.next ?? null,
      points: read.points.map(pointOf(type, false)),
    };
  });

export const listEcgLive = implement(listEcg, (input) =>
  pageOf(
    "electrocardiogram",
    input,
    input.since === undefined
      ? undefined
      : `electrocardiogram.interval.start_time >= "${new Date(input.since).toISOString()}"`
  ).pipe(
    Effect.map(({ next, points }) => ({
      next_page_token: next,
      readings: points,
    }))
  )
);

export const listRhythmNotificationsLive = implement(
  listRhythmNotifications,
  (input) =>
    pageOf("irregular-rhythm-notification", input, undefined).pipe(
      Effect.map(({ next, points }) => ({
        next_page_token: next,
        notifications: points,
      }))
    )
);

/** GET one resource of the user through a service, as a JSON object. */
const resource = (
  account: string | undefined,
  path: string,
  via: HealthService
) =>
  ask({ account, method: "GET", path }, via).pipe(
    Effect.map(({ body }) => body),
    via.as(Schema.JsonObject)
  );

const flag = (value: Json, key: string) => {
  const inner = value[key];
  return Predicate.isBoolean(inner) ? inner : null;
};

export const rhythmStatusLive = implement(rhythmStatus, ({ account }) =>
  resource(account, "/v4/users/me/irnProfile", heartRhythm).pipe(
    Effect.map((found) => ({
      enrolled: flag(found, "enrollmentStatus"),
      last_update: textAt(found, "updateTime") ?? null,
      onboarded: flag(found, "onboardingStatus"),
    }))
  )
);

const Tcx = Schema.Struct({ tcxData: Schema.optionalKey(Schema.String) });

export const exerciseRouteLive = implement(exerciseRoute, (input) =>
  Effect.gen(function* routing() {
    const log = yield* EvlogLogger;
    // Without alt=media Google answers JSON holding the document, which connect reads as JSON.
    const sent = yield* ask(
      {
        account: input.account,
        method: "GET",
        params: { id: input.id },
        path: `/v4/users/me/dataTypes/exercise/dataPoints/{id}:exportExerciseTcx`,
        query: { partialData: input.partial },
      },
      location
    );
    const found = yield* Effect.succeed(sent.body).pipe(location.as(Tcx));
    const tcx = found.tcxData ?? "";
    const trackpoints = tcx.match(/<Trackpoint>/gu)?.length ?? 0;
    const bucket = routeBucket();
    const key = routeKey();
    yield* keepRoute(bucket, key, tcx);
    // How many points, never where they are or where the route was kept.
    log.set({ route: { trackpoints } });
    return { bucket, key, trackpoints };
  })
);

export const getSettingsLive = implement(getSettings, ({ account }) =>
  resource(account, "/v4/users/me/settings", service).pipe(
    Effect.map((found) => {
      const text = (key: string) => textAt(found, key) ?? null;
      return {
        distance_unit: text("distanceUnit"),
        glucose_unit: text("glucoseUnit"),
        height_unit: text("heightUnit"),
        language: text("languageLocale"),
        running_stride: text("strideLengthRunningType"),
        swim_unit: text("swimUnit"),
        temperature_unit: text("temperatureUnit"),
        time_zone: text("timeZone"),
        walking_stride: text("strideLengthWalkingType"),
        water_unit: text("waterUnit"),
        weight_unit: text("weightUnit"),
      };
    })
  )
);

const whole = (value: Json, key: string) => {
  const number = numberAt(value, key);
  return number !== undefined && Number.isInteger(number) ? number : null;
};

export const getProfileLive = implement(getProfile, ({ account }) =>
  resource(account, "/v4/users/me/profile", profile).pipe(
    Effect.map((found) => ({
      age: whole(found, "age"),
      member_since: dateOf(objectAt(found, "membershipStartDate")) ?? null,
      running_stride_auto_mm: whole(found, "autoRunningStrideLengthMm"),
      running_stride_mm: whole(found, "userConfiguredRunningStrideLengthMm"),
      walking_stride_auto_mm: whole(found, "autoWalkingStrideLengthMm"),
      walking_stride_mm: whole(found, "userConfiguredWalkingStrideLengthMm"),
    }))
  )
);

export const extrasLive = [
  listEcgLive,
  listRhythmNotificationsLive,
  rhythmStatusLive,
  exerciseRouteLive,
  getSettingsLive,
  getProfileLive,
] as const;
