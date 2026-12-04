// One Todoist API call through connect: connect adds the account's token and renews it; this
// worker never sees one. The answer is decoded with the function's schema.
import { Effect, pipe, Predicate, Record, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";
import { request, ServiceUnavailable } from "signalbox-connect/contracts";

import { TodoistRefused, UnexpectedAnswer } from "./contracts.ts";
import { SERVICE } from "./service.ts";

type Query = Readonly<Record<string, string | number | undefined>>;

/** Query parameters as strings, without the ones left out. */
export const queryOf = (query: Query): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]]
    )
  );

/** A copy without the keys whose value is undefined, so only given fields are sent. */
export const given = (fields: Readonly<Record<string, unknown>>) =>
  pipe(fields, Record.filter(Predicate.isNotUndefined));

const reasonOf = (body: unknown): string => {
  if (typeof body === "string" && body !== "") {
    return body.slice(0, 300);
  }
  if (Predicate.hasProperty(body, "error") && typeof body.error === "string") {
    return body.error;
  }
  return "no reason given";
};

export interface TodoistCall {
  readonly account: string | undefined;
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly query?: Query;
  readonly body?: Record<string, unknown>;
}

/** Call Todoist as an account and return the answer's body. A non-2xx answer is `TodoistRefused`. */
export const todoist = Effect.fn("todoist.call")(function* todoistCall(
  input: TodoistCall
) {
  const log = yield* EvlogLogger;
  const response = yield* call(request, {
    ...(input.account === undefined ? {} : { account: input.account }),
    ...(input.body === undefined ? {} : { body: input.body }),
    method: input.method,
    path: input.path,
    ...(input.query === undefined ? {} : { query: queryOf(input.query) }),
    service: SERVICE,
  }).pipe(
    Effect.catchTags({
      // Connect is not running, or did not answer in time: nothing a caller can fix, and the
      // sign-in is untouched.
      CallFailed: ({ message }) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: `connect did not answer: ${message}`,
            service: SERVICE,
          })
        ),
      // A path connect refuses, or Todoist not being registered, is a fault in this worker.
      RequestRefused: Effect.die,
      UnknownService: Effect.die,
    })
  );
  log.set({ todoist: { account: response.account, status: response.status } });
  if (response.status < 200 || response.status >= 300) {
    return yield* new TodoistRefused({
      reason: reasonOf(response.body),
      status: response.status,
    });
  }
  return response.body;
});

/** Decode Todoist's answer with the function's schema. */
export const as = <A>(schema: Schema.Codec<A, unknown>) =>
  Effect.flatMap((body: unknown) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(
        (issue) => new UnexpectedAnswer({ reason: issue.message })
      )
    )
  );
