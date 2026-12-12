// Google Health's own reads under the worker's name: who the account is, its devices, a type's
// data points, reconciled or rolled up by day, and which sources wrote them. The wide event gets
// the data type and counts, never a value, a time of a measurement or a device's name.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  identity,
  listDevices,
  listOrigins,
  listPoints as listPointsContract,
  reconcilePoints,
  rollUp as rollUpContract,
} from "./contracts.ts";
import type { DataPoint, Origin } from "./contracts.ts";
import { ask, listPoints, rollUp } from "./google.ts";
import {
  addDays,
  dateOf,
  isInstant,
  objectAt,
  payloadOf,
  sourceOf,
  textAt,
} from "./points.ts";
import type { Json, Point } from "./points.ts";
import { dayOfPoint } from "./records.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { dayFilter, payloadField } from "./types.ts";

const before = (to: string | undefined) =>
  to === undefined ? undefined : addDays(to, 1);

export const idOf = (name: string | undefined) =>
  name?.split("/").at(-1) ?? null;

/** A point as the worker answers it; a reconciled point has no origin. */
export const pointOf =
  (type: string, reconciled: boolean) =>
  (point: Point): DataPoint => {
    const source = sourceOf(point);
    return {
      day: dayOfPoint(point, type) ?? null,
      id: idOf(textAt(point, reconciled ? "dataPointName" : "name")),
      origin: reconciled
        ? null
        : {
            app: source.app ?? null,
            device: source.device ?? null,
            platform: source.platform ?? null,
            recording_method: source.recording ?? null,
          },
      values: payloadOf(point, type) ?? {},
    };
  };

const isSession = (type: string) => type === "sleep" || type === "exercise";

const pageOf =
  (reconciled: boolean) => (input: typeof listPointsContract.input.Type) =>
    Effect.gen(function* page() {
      const log = yield* EvlogLogger;
      const size = Math.min(
        input.limit ?? 100,
        isSession(input.data_type) ? 25 : 1000
      );
      const read = yield* listPoints({
        account: input.account,
        family: input.source_family,
        filter: dayFilter(input.data_type, input.from, before(input.to)),
        pageSize: size,
        pageToken: input.page_token,
        reconcile: reconciled,
        type: input.data_type,
      });
      log.set({ points: { count: read.points.length, type: input.data_type } });
      return {
        next_page_token: read.next ?? null,
        points: read.points.map(pointOf(input.data_type, reconciled)),
      };
    });

export const listPointsLive = implement(listPointsContract, pageOf(false));
export const reconcilePointsLive = implement(reconcilePoints, pageOf(true));

const Identity = Schema.Struct({
  healthUserId: Schema.optionalKey(Schema.String),
  legacyUserId: Schema.optionalKey(Schema.String),
});

export const identityLive = implement(identity, ({ account }) =>
  ask({ account, method: "GET", path: "/v4/users/me/identity" }).pipe(
    Effect.map(({ body }) => body),
    service.as(Identity),
    Effect.map((found) => ({
      fitbit_user_id: found.legacyUserId ?? null,
      health_user_id: found.healthUserId ?? null,
    }))
  )
);

const Devices = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  pairedDevices: Schema.optionalKey(Schema.Array(Schema.JsonObject)),
});

export const listDevicesLive = implement(
  listDevices,
  ({ account, page_token }) =>
    Effect.gen(function* devices() {
      const log = yield* EvlogLogger;
      const page = yield* ask({
        account,
        method: "GET",
        path: "/v4/users/me/pairedDevices",
        query: { pageToken: page_token },
      }).pipe(
        Effect.map(({ body }) => body),
        service.as(Devices)
      );
      // Never the MAC address Google also answers.
      const found = (page.pairedDevices ?? []).map((device: Json) => {
        const level = device.batteryLevel;
        const { features } = device;
        return {
          battery_level:
            Predicate.isNumber(level) && Number.isInteger(level) ? level : null,
          battery_status: textAt(device, "batteryStatus") ?? null,
          features: Array.isArray(features)
            ? features.filter(Predicate.isString)
            : [],
          id: idOf(textAt(device, "name")) ?? "",
          last_sync: textAt(device, "lastSyncTime") ?? null,
          type: textAt(device, "deviceType") ?? null,
          version: textAt(device, "deviceVersion") ?? null,
        };
      });
      log.set({ devices: { count: found.length } });
      return {
        devices: found,
        next_page_token:
          page.nextPageToken === undefined || page.nextPageToken === ""
            ? null
            : page.nextPageToken,
      };
    })
);

export const rollUpLive = implement(rollUpContract, (input) =>
  Effect.gen(function* rolling() {
    const log = yield* EvlogLogger;
    const page = yield* rollUp({
      account: input.account,
      before: addDays(input.to, 1),
      family: input.source_family,
      from: input.from,
      pageToken: input.page_token,
      type: input.data_type,
    });
    const days = page.days.flatMap((day) => {
      const date = dateOf(objectAt(day, "civilStartTime", "date"));
      return date === undefined
        ? []
        : [
            {
              date,
              values: objectAt(day, payloadField(input.data_type)) ?? {},
            },
          ];
    });
    log.set({ rollup: { days: days.length, type: input.data_type } });
    return { days, next_page_token: page.next ?? null };
  })
);

/** When a point happened, for first and last seen: its start, sample time or day. */
const timeOf = (point: Point, type: string): string | undefined => {
  const payload = payloadOf(point, type);
  const at =
    textAt(objectAt(payload, "interval"), "startTime") ??
    textAt(objectAt(payload, "sampleTime"), "physicalTime");
  return at !== undefined && isInstant(at)
    ? at
    : dateOf(objectAt(payload, "date"));
};

const earlier = (a: string, b: string) => Date.parse(a) < Date.parse(b);

/** Add one point to the origins seen; answers the point's day. */
const tally = (found: Map<string, Origin>, point: Point, type: string) => {
  const source = sourceOf(point);
  const at = timeOf(point, type) ?? "";
  const key = [
    type,
    source.platform,
    source.app,
    source.device,
    source.recording,
  ].join("|");
  const seen = found.get(key) ?? {
    app: source.app ?? null,
    data_type: type,
    device: source.device ?? null,
    first: at,
    last: at,
    platform: source.platform ?? null,
    points: 0,
    recording_method: source.recording ?? null,
  };
  found.set(key, {
    ...seen,
    first:
      seen.first === "" || (at !== "" && earlier(at, seen.first))
        ? at
        : seen.first,
    last:
      seen.last === "" || (at !== "" && earlier(seen.last, at))
        ? at
        : seen.last,
    points: seen.points + 1,
  });
  return dayOfPoint(point, type);
};

export const listOriginsLive = implement(listOrigins, (input) =>
  Effect.gen(function* origins() {
    const log = yield* EvlogLogger;
    const { requestsPerPull } = yield* settings.get;
    const found = new Map<string, Origin>();
    let requests = 0;
    let points = 0;
    let stopped: { data_type: string; read_back_to: string | null } | null =
      null;
    for (const type of input.data_types) {
      let token: string | undefined;
      let oldest: string | null = null;
      do {
        if (requests >= requestsPerPull) {
          stopped = { data_type: type, read_back_to: oldest };
          break;
        }
        const page = yield* listPoints({
          account: input.account,
          filter: dayFilter(type, input.from, before(input.to)),
          pageSize: isSession(type) ? 25 : 10_000,
          pageToken: token,
          type,
        });
        requests += 1;
        points += page.points.length;
        for (const point of page.points) {
          const day = tally(found, point, type);
          if (day !== undefined && (oldest === null || day < oldest)) {
            oldest = day;
          }
        }
        token = page.next;
      } while (token !== undefined);
      if (stopped !== null) {
        break;
      }
    }
    // Counts only: never a platform's times or a device's name.
    log.set({
      origins: {
        complete: stopped === null,
        found: found.size,
        points,
        requests,
        types: input.data_types.length,
      },
    });
    return {
      complete: stopped === null,
      origins: [...found.values()],
      stopped,
    };
  })
);
