// One request to Google Health through connect. It is the kit's `service.send` with two failures
// read out of Google's error body, which the kit reduces to a sentence: an account that has not
// set up Google Health, with the link where the person does, and a 429 with how long to wait.
import { request, ServiceUnavailable } from "connect/contracts";
import { queryOf, ServiceRefused } from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, Predicate, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";

import { HealthNotSetUp, RateLimited } from "./failures.ts";
import { service } from "./service.ts";

/** Where Google sends a person to set up Google Health, when its answer names no other. */
export const SET_UP_URL = "https://fitbit.google.com/auth/signup";

const MOST_REASON = 300;

const field = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Google's `{ error: { message, status, details: [{ reason, metadata }] } }`. */
const errorOf = (body: unknown) => {
  const error = field(body, "error");
  const details = field(error, "details");
  const infos: readonly unknown[] = Array.isArray(details) ? details : [];
  const linked = infos.find(
    (each) => field(each, "reason") === "ACCOUNT_NOT_LINKED"
  );
  return {
    message:
      text(field(error, "message")) ??
      text(error) ??
      text(body) ??
      "no reason given",
    notLinked: linked !== undefined,
    setUpUrl: text(field(field(linked, "metadata"), "redirect_uri")),
  };
};

const secondsOf = (header: string | undefined): number | undefined => {
  const seconds = Number(header);
  return header !== undefined && Number.isInteger(seconds) && seconds >= 0
    ? seconds
    : undefined;
};

/** Send one request as the account; the account that answered and the answer's body. */
export const ask = Effect.fn("google-health.send")(function* ask(
  input: ServiceCall
) {
  const log = yield* EvlogLogger;
  const response = yield* call(request, {
    ...(input.account === undefined ? {} : { account: input.account }),
    ...(input.body === undefined ? {} : { body: input.body }),
    method: input.method,
    path: input.path,
    ...(input.query === undefined ? {} : { query: queryOf(input.query) }),
    service: service.id,
  }).pipe(
    Effect.catchTags({
      // Connect is not running or did not answer in time: the sign-in is untouched.
      CallFailed: ({ message }) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: `connect did not answer: ${message}`,
            service: service.id,
          })
        ),
      // A path connect refuses, or the service not being registered, is a fault in the worker.
      RequestRefused: Effect.die,
      UnknownService: Effect.die,
    })
  );
  // The account's name and the status only: never what Google answered.
  log.set({
    "google-health": { account: response.account, status: response.status },
  });
  if (response.status >= 200 && response.status < 300) {
    return { account: response.account, body: response.body };
  }
  const error = errorOf(response.body);
  if (response.status === 400 && error.notLinked) {
    const url = error.setUpUrl ?? SET_UP_URL;
    return yield* new HealthNotSetUp({
      reason: `This Google account has not set up Google Health yet, so there is no health data to read. The person opens ${url} in a browser signed in to the account, sets it up, and tries again.`,
      set_up_url: url,
    });
  }
  if (response.status === 429) {
    const wait = secondsOf(response.headers?.["retry-after"]);
    return yield* new RateLimited({
      reason: `Google Health is limiting requests for this account (300 a minute, fewer for an unverified app)${wait === undefined ? "" : `; try again in ${wait} seconds`}.`,
      ...(wait === undefined ? {} : { retry_after_seconds: wait }),
    });
  }
  return yield* new ServiceRefused({
    reason: error.message.slice(0, MOST_REASON),
    service: service.service.name,
    status: response.status,
  });
});

const Points = Schema.Array(Schema.Record(Schema.String, Schema.Unknown));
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

const pathOf = (type: string, method = "") =>
  `/v4/users/me/dataTypes/${encodeURIComponent(type)}/dataPoints${method}`;

/** One page of a data type's points, newest first, or of its reconciled stream. */
export const listPoints = (input: {
  readonly account: string | undefined;
  readonly type: string;
  readonly filter: string | undefined;
  readonly pageSize: number;
  readonly pageToken: string | undefined;
  readonly family?: Family | undefined;
  readonly reconcile?: boolean;
}) =>
  ask({
    account: input.account,
    method: "GET",
    path: pathOf(input.type, input.reconcile === true ? ":reconcile" : ""),
    query: {
      dataSourceFamily: familyOf(input.family),
      filter: input.filter,
      pageSize: input.pageSize,
      pageToken: input.pageToken,
    },
  }).pipe(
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

/** Daily roll-ups of a data type for days `from` (included) to `before` (excluded). */
export const rollUp = (input: {
  readonly account: string | undefined;
  readonly type: string;
  readonly from: string;
  readonly before: string;
  readonly pageToken?: string | undefined;
  readonly family?: Family | undefined;
}) =>
  ask({
    account: input.account,
    body: {
      range: { end: civil(input.before), start: civil(input.from) },
      windowSizeDays: 1,
      ...(input.family === undefined
        ? {}
        : { dataSourceFamily: familyOf(input.family) }),
      ...(input.pageToken === undefined ? {} : { pageToken: input.pageToken }),
    },
    method: "POST",
    path: pathOf(input.type, ":dailyRollUp"),
  }).pipe(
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
