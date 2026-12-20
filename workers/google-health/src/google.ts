// One request to Google Health through connect. It is the kit's `service.send` with two failures
// read out of Google's error body, which the kit reduces to its status and code: an account that has not
// set up Google Health, with the link where the person does, and a 429 with how long to wait.
import { request, ServiceUnavailable } from "connect/contracts";
import {
  googleErrors,
  queryOf,
  ServiceRefused,
  statusMeant,
} from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";
import { GOOGLE_HEALTH_SET_UP_URL } from "health/contracts";
import { call, EvlogLogger } from "iii-effect";

import {
  GOOGLE_HEALTH_NOT_SET_UP_REASON,
  HealthNotSetUp,
  RateLimited,
} from "./failures.ts";
import { asJson, bodyOf, listAt, textAt } from "./points.ts";
import type { Building } from "./points.ts";
import { readerOf, versionOf } from "./routes.ts";
import { service } from "./service.ts";
import type { HealthService } from "./service.ts";

/** Where Google sends a person to set up Google Health, when its answer names no other. */
export const SET_UP_URL = GOOGLE_HEALTH_SET_UP_URL;

/** Google's `{ error: { message, status, details: [{ reason, metadata }] } }`, but its message. */
const errorOf = (answer: Schema.Json | undefined) => {
  const body = asJson(answer);
  const error = body?.error;
  const errorObject = asJson(error);
  const details = listAt(errorObject, "details");
  const linked = details.find(
    (each) => textAt(each, "reason") === "ACCOUNT_NOT_LINKED"
  );
  const status = textAt(errorObject, "status");
  return {
    // Google's canonical code, as the kit keeps it for every Google service; never its message.
    code:
      status !== undefined && googleErrors.codes.includes(status)
        ? status
        : "other",
    // Where Google says to set it up (its redirect_uri) is Google's text: never passed on.
    notLinked: linked !== undefined,
  };
};

const secondsOf = (header: string | undefined): number | undefined => {
  const seconds = Number(header);
  return header !== undefined && Number.isInteger(seconds) && seconds >= 0
    ? seconds
    : undefined;
};

/** What a RateLimited says: the reason, and the wait when Google gave one. */
interface Limited {
  readonly reason: string;
  retry_after_seconds?: number;
}

/**
 * Send one request as the account, through `via` (the reading service unless given; the one whose
 * scopes the request needs otherwise); the account that answered and the answer's body.
 */
export const ask = Effect.fn("google-health.send")(function* ask(
  input: ServiceCall,
  via: HealthService = service
) {
  const log = yield* EvlogLogger;
  const sent: Building<typeof request.input.Type> = {
    method: input.method,
    path: input.path,
    service: via.id,
  };
  if (input.account !== undefined) {
    sent.account = input.account;
  }
  if (input.body !== undefined) {
    sent.body = input.body;
  }
  if (input.query !== undefined) {
    sent.query = queryOf(input.query);
  }
  if (input.params !== undefined) {
    sent.params = queryOf(input.params);
  }
  const response = yield* call(request, sent).pipe(
    Effect.catchTags({
      // Connect is not running or did not answer in time: the sign-in is untouched.
      CallFailed: ({ message }) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: `connect did not answer: ${message}`,
            service: via.id,
          })
        ),
      // A path connect refuses, or the service not being registered, is a fault in the worker.
      // Connect refuses this only for a service only its own worker reads (auth.read_by: owner),
      // which this one is not: a fault, as in connect's kit.
      NotOwner: Effect.die,
      RequestRefused: Effect.die,
      UnknownService: Effect.die,
    })
  );
  // The account's name and the status only: never what Google answered.
  log.set({
    "google-health": {
      account: response.account,
      service: via.id,
      status: response.status,
    },
  });
  if (response.status >= 200 && response.status < 300) {
    return { account: response.account, body: response.body };
  }
  const error = errorOf(bodyOf(response.body));
  if (response.status === 400 && error.notLinked) {
    return yield* new HealthNotSetUp({
      reason: GOOGLE_HEALTH_NOT_SET_UP_REASON,
      set_up_url: SET_UP_URL,
    });
  }
  if (response.status === 429) {
    const wait = secondsOf(response.headers?.["retry-after"]);
    const limited: Limited = {
      reason: `Google Health is limiting requests for this account (by default 300 a minute, 150 for an app Google has not verified)${wait === undefined ? "" : `; try again in ${wait} seconds`}.`,
    };
    if (wait !== undefined) {
      limited.retry_after_seconds = wait;
    }
    return yield* new RateLimited(limited);
  }
  // Google's message may echo what the request carried: only its status and Google's code
  // reach the caller.
  return yield* new ServiceRefused({
    code: error.code,
    reason: statusMeant(response.status),
    service: via.service.name,
    status: response.status,
  });
});

const Points = Schema.Array(Schema.JsonObject);
const Page = Schema.Struct({
  dataPoints: Schema.optionalKey(Points),
  nextPageToken: Schema.optionalKey(Schema.String),
});
const RollUpPage = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  rollupDataPoints: Schema.optionalKey(Points),
});

/** Which sources a read takes in; all of them unless given. */
export type Family =
  | "all-sources"
  | "google-wearables"
  | "google-sources"
  | "self-sources";

const familyOf = (family: Family | undefined) =>
  family === undefined ? undefined : `users/me/dataSourceFamilies/${family}`;

/** A data type's points, under the API version that has the type. */
export const pointsAt = (type: string, method = "") => ({
  params: { type },
  path: `/${versionOf(type)}/users/me/dataTypes/{type}/dataPoints${method}`,
});

/**
 * One page of a data type's points, newest first, or of its reconciled stream, through the service
 * whose scope reads the type.
 */
export const listPoints = (input: {
  readonly account: string | undefined;
  readonly type: string;
  readonly filter: string | undefined;
  readonly pageSize: number;
  readonly pageToken: string | undefined;
  readonly family?: Family | undefined;
  readonly reconcile?: boolean;
}) =>
  ask(
    {
      account: input.account,
      method: "GET",
      ...pointsAt(input.type, input.reconcile === true ? ":reconcile" : ""),
      query: {
        dataSourceFamily: familyOf(input.family),
        filter: input.filter,
        pageSize: input.pageSize,
        pageToken: input.pageToken,
      },
    },
    readerOf(input.type)
  ).pipe(
    Effect.flatMap(({ account, body }) =>
      Effect.succeed(body).pipe(
        service.as(Page),
        Effect.map((page) => ({
          account,
          next: page.nextPageToken === "" ? undefined : page.nextPageToken,
          points: page.dataPoints ?? [],
        }))
      )
    )
  );

const civil = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return { date: { day: date, month, year }, time: {} };
};

const rangeOf = (from: string, before: string) => ({
  end: civil(before),
  start: civil(from),
});

/** A dailyRollUp request: the days, one a window, and the family and page when given. */
interface RollUpBody {
  readonly range: ReturnType<typeof rangeOf>;
  readonly windowSizeDays: number;
  dataSourceFamily?: string;
  pageToken?: string;
}

const rollUpBody = (input: {
  readonly from: string;
  readonly before: string;
  readonly pageToken?: string | undefined;
  readonly family?: Family | undefined;
}) => {
  const body: RollUpBody = {
    range: rangeOf(input.from, input.before),
    windowSizeDays: 1,
  };
  const family = familyOf(input.family);
  if (family !== undefined) {
    body.dataSourceFamily = family;
  }
  if (input.pageToken !== undefined) {
    body.pageToken = input.pageToken;
  }
  return body;
};

/** Daily roll-ups of a data type for days `from` (included) to `before` (excluded). */
export const rollUp = (input: {
  readonly account: string | undefined;
  readonly type: string;
  readonly from: string;
  readonly before: string;
  readonly pageToken?: string | undefined;
  readonly family?: Family | undefined;
}) =>
  ask(
    {
      account: input.account,
      body: rollUpBody(input),
      method: "POST",
      ...pointsAt(input.type, ":dailyRollUp"),
    },
    readerOf(input.type)
  ).pipe(
    Effect.flatMap(({ account, body }) =>
      Effect.succeed(body).pipe(
        service.as(RollUpPage),
        Effect.map((page) => ({
          account,
          days: page.rollupDataPoints ?? [],
          next: page.nextPageToken === "" ? undefined : page.nextPageToken,
        }))
      )
    )
  );
