// Requests to GitHub's Actions service for one repository, as GitHub's own client makes them
// (github.com/actions/scaleset, a public preview). Two tokens, each bought with the one before:
// connect's registration (an hour, registration.ts) and the access it buys (ten minutes). Neither
// is ever said, nor what GitHub answered to a refusal: that may repeat what was sent.
import {
  Clock,
  Duration,
  Effect,
  Option,
  Redacted,
  Ref,
  Schedule,
  Schema,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { Registrations } from "./registration.ts";

export const API_VERSION = "6.0-preview";
/** Bought again this long before it ends. */
const AHEAD_MS = 60_000;
/** A request that failed for a passing reason is made again this often, after 1, 2, 4 and 8 seconds. */
const RETRIES = 4;
const RETRY_MS = 1000;
const TOO_MANY = 429;
const SERVERS_OWN = 500;

/** GitHub did not do what was asked: its status, and what that was. */
export class ActionsFailed extends Schema.TaggedError<ActionsFailed>()(
  "ActionsFailed",
  { status: Schema.NullOr(Schema.Int), what: Schema.String }
) {
  override get message() {
    return this.status === null
      ? `GitHub did not answer: ${this.what}`
      : `GitHub answered ${this.status}: ${this.what}`;
  }
}

const Access = Schema.Struct({
  token: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
});
const Claims = Schema.fromJsonString(Schema.Struct({ exp: Schema.Finite }));

/** The end of a token GitHub signs, from its own claims, in milliseconds. */
const endOf = (token: string) =>
  Schema.decodeUnknownEffect(Claims)(
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString()
  ).pipe(
    Effect.map(({ exp }) => exp * 1000),
    // Not a token we can read: good for this once.
    Effect.orElseSucceed(() => 0)
  );

export const addressOf = (base: string, path: string) =>
  `${base.replace(/\/+$/u, "")}/${path}`;

/** GitHub's own trouble, or the network's: what the next try may not meet. */
const isPassing = ({ status }: ActionsFailed) =>
  status === null || status === TOO_MANY || status >= SERVERS_OWN;

/** The answer's body, or that it is not what GitHub has answered until now. */
export const read =
  <A>(what: string, schema: Schema.Codec<A, unknown>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(
        () =>
          new ActionsFailed({
            status: response.status,
            what: `${what}, and the answer does not read`,
          })
      )
    );

type Json = Readonly<Record<string, Schema.Json>>;

export interface Asked {
  readonly body?: Json;
  readonly method: "DELETE" | "GET" | "PATCH" | "POST";
  /** Below the service's address for this repository. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  /** What it is for, as a failure says it. */
  readonly what: string;
}

/** The service for `repository`. `api` is GitHub's API, a stand-in's in tests. */
export const actionsService = Effect.fnUntraced(function* actionsService(
  api: string,
  repository: string,
  retryMs: number | undefined = RETRY_MS
) {
  const registrations = yield* Registrations;
  const client = yield* HttpClient.HttpClient;
  const bought = yield* Ref.make(
    Option.none<{
      readonly ends: number;
      readonly token: string;
      readonly url: string;
    }>()
  );

  /** One request. Any status but a success is a failure, a redirect included. */
  const sendOnce = Effect.fnUntraced(function* sendOnce(
    what: string,
    request: HttpClientRequest.HttpClientRequest,
    seconds = 30
  ) {
    const response = yield* client
      .execute(
        HttpClientRequest.setHeader(request, "user-agent", "iii-github-runner")
      )
      .pipe(
        Effect.timeout(`${seconds} seconds`),
        Effect.mapError(() => new ActionsFailed({ status: null, what })),
        // No span: an address holds a queue's key. No redirect is followed with a token.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
        })
      );
    return response.status >= 200 && response.status < 300
      ? response
      : yield* new ActionsFailed({ status: response.status, what });
  });
  const send = (
    what: string,
    request: HttpClientRequest.HttpClientRequest,
    seconds?: number
  ) =>
    sendOnce(what, request, seconds).pipe(
      Effect.retry({
        schedule: Schedule.exponential(Duration.millis(retryMs)),
        times: RETRIES,
        while: isPassing,
      })
    );

  const access = Effect.gen(function* access() {
    const now = yield* Clock.currentTimeMillis;
    const known = yield* Ref.get(bought);
    if (Option.isSome(known) && known.value.ends - now > AHEAD_MS) {
      return known.value;
    }
    const what = "access to its queue";
    const registration = yield* registrations.ask(repository);
    const given = yield* send(
      what,
      HttpClientRequest.post(
        addressOf(api, "actions/runner-registration")
      ).pipe(
        HttpClientRequest.setHeader(
          "authorization",
          `RemoteAuth ${Redacted.value(registration)}`
        ),
        HttpClientRequest.bodyJsonUnsafe({
          runner_event: "register",
          url: `https://github.com/${repository}`,
        })
      )
    ).pipe(
      Effect.flatMap(read(what, Access)),
      // One GitHub no longer takes is asked for anew next time. Its own trouble says nothing about it.
      Effect.tapError((failed) =>
        isPassing(failed) ? Effect.void : registrations.forget(repository)
      )
    );
    const made = { ...given, ends: yield* endOf(given.token) };
    yield* Ref.set(bought, Option.some(made));
    return made;
  });

  /** One request to the service itself. */
  const ask = Effect.fnUntraced(function* ask({
    body,
    method,
    path,
    query = {},
    what,
  }: Asked) {
    const { token, url } = yield* access;
    const request = HttpClientRequest.make(method)(addressOf(url, path)).pipe(
      HttpClientRequest.setUrlParams({ ...query, "api-version": API_VERSION }),
      HttpClientRequest.bearerToken(token)
    );
    return yield* send(
      what,
      body === undefined
        ? request
        : HttpClientRequest.bodyJsonUnsafe(request, body)
    ).pipe(
      Effect.tapError(({ status }) =>
        status === 401 ? Ref.set(bought, Option.none()) : Effect.void
      )
    );
  });

  return { ask, send, sendOnce };
});
