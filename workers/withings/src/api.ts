// One request to Withings through connect, and what its answer means. Withings answers HTTP 200
// to nearly everything and says how it went in the body's `status`: 0 is success, anything else a
// refusal with an `error` text. Connect turns the token refusals into a sign-in; the rest arrive
// here and become `WithingsRefused`. Connect offers no Withings sign-in, so nothing is sent and
// every request is `SignInNotOffered`.
import { Effect, Predicate, Schema, SchemaIssue } from "effect";

import {
  SignInNotOffered,
  UnexpectedAnswer,
  WithingsRefused,
} from "./contracts.ts";
import { NOT_OFFERED, service, SignIn } from "./service.ts";

/** Goes on only while a Withings sign-in is offered; otherwise fails saying why. */
export const offered = Effect.gen(function* signingIn() {
  const signIn = yield* SignIn;
  return yield* signIn === "offered"
    ? Effect.void
    : Effect.fail(new SignInNotOffered({ reason: NOT_OFFERED }));
});

/** One of Withings' operations: a path and its `action`. */
export interface Endpoint {
  readonly path: string;
  readonly action: string;
}

export const GETMEAS: Endpoint = { action: "getmeas", path: "/measure" };
export const GETACTIVITY: Endpoint = {
  action: "getactivity",
  path: "/v2/measure",
};
export const GETINTRADAY: Endpoint = {
  action: "getintradayactivity",
  path: "/v2/measure",
};
export const GETWORKOUTS: Endpoint = {
  action: "getworkouts",
  path: "/v2/measure",
};
export const GETSUMMARY: Endpoint = { action: "getsummary", path: "/v2/sleep" };
export const SLEEPGET: Endpoint = { action: "get", path: "/v2/sleep" };
export const GETDEVICE: Endpoint = { action: "getdevice", path: "/v2/user" };
export const GETGOALS: Endpoint = { action: "getgoals", path: "/v2/user" };
export const HEARTLIST: Endpoint = { action: "list", path: "/v2/heart" };
export const HEARTGET: Endpoint = { action: "get", path: "/v2/heart" };
export const CONFIRMUSER: Endpoint = {
  action: "confirmuser",
  path: "/v2/measure",
};

/** An endpoint's name on wide events, such as `measure/getmeas`. */
export const nameOf = (endpoint: Endpoint) =>
  `${endpoint.path.split("/").at(-1) ?? ""}/${endpoint.action}`;

const Envelope = Schema.Struct({
  body: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
  status: Schema.Finite,
});

const MOST_REASON = 300;

// Where an answer differed from what is expected, by field path only: the decoder's own words
// quote the value it found, and a value is a person's health data. Series are keyed by the
// moment measured, so a key of digits is masked too.
const partOf = (part: PropertyKey | { readonly key: PropertyKey }): string => {
  const key = Predicate.isObject(part) ? part.key : part;
  const text = Predicate.isSymbol(key)
    ? (key.description ?? "symbol")
    : String(key);
  return /^\d+$/u.test(text) ? "*" : text;
};

const placesOf = (issue: SchemaIssue.Issue) =>
  [
    ...new Set(
      SchemaIssue.makeFormatterStandardSchemaV1()(issue).issues.map((one) =>
        (one.path ?? []).map(partOf).join(".")
      )
    ),
  ]
    .slice(0, 5)
    .join(", ");

const unexpected = (endpoint: Endpoint, issue: SchemaIssue.Issue) =>
  new UnexpectedAnswer({
    reason: `${nameOf(endpoint)} answered in a shape this worker does not read (at ${placesOf(issue) || "the top"})`,
    service: "Withings",
  });

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

/**
 * Ask Withings one thing as an account and decode the answer's body. A body `status` other than
 * 0 is `WithingsRefused`; an answer of another shape is `UnexpectedAnswer`.
 */
export const ask = <A>(
  account: string | undefined,
  endpoint: Endpoint,
  query: Query,
  schema: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* asking() {
    yield* offered;
    const answer = yield* service.send({
      account,
      method: "GET",
      path: endpoint.path,
      query: { action: endpoint.action, ...query },
    });
    const envelope = yield* Schema.decodeUnknownEffect(Envelope)(answer).pipe(
      Effect.mapError(({ issue }) => unexpected(endpoint, issue))
    );
    if (envelope.status !== 0) {
      return yield* new WithingsRefused({
        reason:
          Predicate.isString(envelope.error) && envelope.error !== ""
            ? envelope.error.slice(0, MOST_REASON)
            : "no reason given",
        status: envelope.status,
      });
    }
    return yield* Schema.decodeUnknownEffect(schema)(envelope.body).pipe(
      Effect.mapError(({ issue }) => unexpected(endpoint, issue))
    );
  });
