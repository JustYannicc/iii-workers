// What a service worker needs from connect, in one import (`connect/service`): its
// description registered with connect, the `account` field and failures its functions share, and
// one call that sends a request as an account. A service worker never sees a token or a key.
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import { pipe } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { EvlogLogger } from "evlog/effect";
import { call } from "iii-effect/client";

import { readAnswerJson } from "./answer-json.ts";
import { getAccount, registerService, request } from "./contracts.ts";
import type { Service, Withheld } from "./contracts.ts";
import {
  serviceContract,
  ServiceRefused,
  ServiceUnavailable,
  UnexpectedAnswer,
} from "./service-contract.ts";

export type { Service } from "./contracts.ts";
export {
  AccountLabel,
  AccountNotFound,
  AnswerTooLarge,
  Id,
  serviceContract,
  serviceFailures,
  ServiceRefused,
  ServiceUnavailable,
  SignInRequired,
  slug,
  UnexpectedAnswer,
} from "./service-contract.ts";

/** Base64 as text; text that is not Base64 as it is. Works without Node, so a page can load the kit. */
const textOf = (base64: string) =>
  Result.getOrElse(Base64.decodeString(base64), () => base64);

// The most of a refusal's reason that is passed on.
const MOST_REASON = 300;

type Query = Readonly<Record<string, string | number | boolean | undefined>>;
type Params = Readonly<Record<string, string | number | undefined>>;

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

// A refusal fetched as bytes is usually JSON all the same; one that cannot be read with
// certainty says nothing.
const readRefusal = (text: string): unknown => {
  const answer = readAnswerJson(text);
  if ("json" in answer) {
    return answer.json;
  }
  return answer.unread === "not_json" ? text : "";
};

const reasonOf = (body: unknown): string => {
  if (typeof body === "string" && body !== "") {
    return body.slice(0, MOST_REASON);
  }
  for (const field of ["error_description", "message", "error"]) {
    const value = Predicate.hasProperty(body, field) ? body[field] : undefined;
    if (typeof value === "string" && value !== "") {
      return value.slice(0, MOST_REASON);
    }
    // Google and others nest it: { error: { message } }.
    if (
      Predicate.hasProperty(value, "message") &&
      typeof value.message === "string"
    ) {
      return value.message.slice(0, MOST_REASON);
    }
  }
  return "no reason given";
};

/** One request to the service's API, as one of its accounts. */
export interface ServiceCall {
  /** The account to act as; the default account when left out. */
  readonly account?: string | undefined;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /**
   * A path under the service's base_url. With `params`, a template of one: `{name}` is filled
   * with the value encoded as one segment, `{name*}` with each of its `/`-separated segments
   * encoded, `{+name}` (after a fixed prefix) with a path a caller gave whole and already
   * encoded, as it is. Connect records the template, so a person's words in a path stay off traces: every
   * value goes through `params`.
   */
  readonly path: string;
  /** The values of the template's placeholders, by name; one left undefined is left out. */
  readonly params?: Params | undefined;
  readonly query?: Query | undefined;
  /** Sent as JSON. Not with `bytes`: connect refuses a request with both. */
  readonly body?: unknown;
  /** In place of `body`: bytes to send as they are, such as a file to upload. */
  readonly bytes?:
    | { readonly base64: string; readonly content_type: string }
    | undefined;
  /** The Accept header, for an API that picks what to send by it. JSON unless given. */
  readonly accept?: string | undefined;
  /**
   * For a service whose api declares discovered origins: the id of the item (a server) to send
   * to, at one of its own addresses with its own token, which connect keeps.
   */
  readonly target?: string | undefined;
  /**
   * For an Amazon device sign-in: the store the request goes to, one of the description's
   * auth.sites, such as api.audible.de. Connect refuses any other before the token is added.
   */
  readonly site?: string | undefined;
}

/** A file or an image as the service answered it. */
export interface Download {
  readonly base64: string;
  readonly content_type: string | null;
}

/** Everything a service worker shares across its functions, made from its description. */
export const defineService = (service: Service) => {
  // The account field and the failures, as a contracts file gets them without the kit.
  const shared = serviceContract(service);

  // One request through connect; a non-2xx answer is `ServiceRefused`.
  const exchange = Effect.fn(`${service.id}.send`)(function* exchange(
    input: ServiceCall,
    answer: "json" | "base64"
  ) {
    const log = yield* EvlogLogger;
    const sent = {
      ...(input.account === undefined ? {} : { account: input.account }),
      ...(answer === "json" ? {} : { answer }),
      ...(input.accept === undefined ? {} : { accept: input.accept }),
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.bytes === undefined
        ? {}
        : {
            body_base64: input.bytes.base64,
            content_type: input.bytes.content_type,
          }),
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: queryOf(input.query) }),
      service: service.id,
    };
    // A request to a discovered target, or to one of an Amazon device sign-in's stores, names
    // it; any other goes as it always has.
    const targeted =
      input.target === undefined ? sent : { ...sent, target: input.target };
    const aimed =
      input.site === undefined ? targeted : { ...targeted, site: input.site };
    // A plain path goes as it always has, with no params key at all.
    const response = yield* call(
      request,
      input.params === undefined
        ? aimed
        : { ...aimed, params: queryOf(input.params) }
    ).pipe(
      Effect.catchTags({
        // Connect is not running, or did not answer in time: nothing a caller can fix, and the
        // sign-in is untouched.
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
    log.set({
      [service.id]: {
        account: response.account,
        labels: response.labels,
        status: response.status,
      },
    });
    if (response.status < 200 || response.status >= 300) {
      return yield* new ServiceRefused({
        // A refusal asked for as bytes is still usually words.
        reason: reasonOf(
          answer === "base64" && typeof response.body === "string"
            ? readRefusal(textOf(response.body))
            : response.body
        ),
        service: service.name,
        status: response.status,
      });
    }
    return response;
  });

  /** Send a request as an account and return the answer's body. A non-2xx answer is `ServiceRefused`. */
  const send = (input: ServiceCall) =>
    exchange(input, "json").pipe(Effect.map((response) => response.body));

  /** Fetch a file or an image as it is. Larger than connect's most_answer_megabytes: `AnswerTooLarge`. */
  const download = (input: ServiceCall) =>
    exchange(input, "base64").pipe(
      Effect.flatMap((response) =>
        typeof response.body === "string"
          ? Effect.succeed<Download>({
              base64: response.body,
              content_type: response.content_type ?? null,
            })
          : Effect.fail(
              new UnexpectedAnswer({
                reason: "the answer to a download was not a file",
                service: service.name,
              })
            )
      )
    );

  return {
    /** The field every function takes to pick an account. */
    account: shared.account,
    /** Decode an answer with the function's schema; a mismatch is `UnexpectedAnswer`. */
    as: <A>(schema: Schema.Codec<A, unknown>) =>
      Effect.flatMap((body: unknown) =>
        Schema.decodeUnknownEffect(schema)(body).pipe(
          Effect.mapError(
            (issue) =>
              new UnexpectedAnswer({
                reason: issue.message,
                service: service.name,
              })
          )
        )
      ),
    /** What any of the service's functions can fail with. The first two need a person. */
    Failure: shared.Failure,
    id: service.id,
    /**
     * Tells connect about the service when the worker starts. Connect keeps it, so once is
     * enough; it is repeated until connect answers because either worker may start first.
     */
    registered: Layer.effectDiscard(
      call(registerService, service).pipe(
        Effect.tapError((failure) =>
          Effect.logWarning(`connect is not answering yet: ${failure.message}`)
        ),
        Effect.retry({
          schedule: Schedule.spaced("5 seconds"),
          // A description connect refuses will not be taken on the next try either.
          while: (failure) => failure._tag === "CallFailed",
        }),
        Effect.catchTag("ServiceRejected", ({ message }) =>
          Effect.logError(message)
        ),
        Effect.forkScoped
      )
    ),
    /**
     * The account a call would use, with its labels and state, without calling the service: the
     * one named, or the default. What a rule needs to know before the call runs.
     */
    find: (account?: string) =>
      call(getAccount, {
        ...(account === undefined ? {} : { account }),
        service: service.id,
      }).pipe(
        Effect.catchTag("CallFailed", ({ message }) =>
          Effect.fail(
            new ServiceUnavailable({
              reason: `connect did not answer: ${message}`,
              service: service.id,
            })
          )
        ),
        Effect.catchTag("UnknownService", Effect.die)
      ),
    download,
    send,
    service,
  };
};

const GOOGLE_IDENTITY_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
];

/**
 * Sign-in suites: services that share one sign-in. Each gives the service everything about signing
 * in; the service adds what is its own.
 */
export const suites = {
  /**
   * Google: one OAuth app for every Google service, registered once by whoever runs the engine
   * (connect::clients::set). `scopes` are the service's own, spelled as Google returns them, full
   * URLs. Who signed in is asked of Google itself, the same for every Google service, so Sheets
   * or Docs need no who-am-I of their own.
   */
  google: (service: {
    readonly id: string;
    readonly name: string;
    readonly base_url: string;
    readonly scopes: readonly string[];
    readonly withhold?: readonly Withheld[];
    /** A product few accounts need, such as Admin: left unticked on the page. */
    readonly opt_in?: boolean;
  }): Service => ({
    api: {
      base_url: service.base_url,
      ...(service.withhold === undefined ? {} : { withhold: service.withhold }),
    },
    auth: {
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      authorization_params: {
        // A refresh token comes only with offline access and a fresh consent; granted scopes add
        // up, so turning on another Google service keeps the ones before.
        access_type: "offline",
        include_granted_scopes: "true",
        prompt: "select_account consent",
      },
      client: { type: "operator" },
      issuer: "https://accounts.google.com",
      // What Google needs to say who signed in, then the service's own.
      scopes: [...GOOGLE_IDENTITY_SCOPES, ...service.scopes],
      token_endpoint: "https://oauth2.googleapis.com/token",
      type: "oauth2",
    },
    // Where whoever runs the engine registers the one Google app, for the Connections page.
    connecting: {
      app_from: {
        how: "Google Cloud, APIs and Services, Credentials: Create credentials, OAuth client ID, Web application, with the redirect address shown here. Enable each Google service's API you turn on, and while the consent screen is in testing add yourself as a test user.",
        url: "https://console.cloud.google.com/apis/credentials",
      },
    },
    id: service.id,
    identity: {
      id: "sub",
      name: "email",
      url: "https://openidconnect.googleapis.com/v1/userinfo",
    },
    name: service.name,
    ...(service.opt_in === true ? { opt_in: true } : {}),
    suite: { id: "google", name: "Google" },
  }),
};
