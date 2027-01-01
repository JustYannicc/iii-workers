// One request to the shop, its answer checked and decoded, and what it was about on the wide
// event. Only the route's name and the status go on the event: never a body, which holds the
// person's own data.
import { Effect, Predicate, Schema, SchemaIssue } from "effect";
import { flow } from "effect/Function";
import { EvlogLogger } from "iii-effect";

import {
  NotFound,
  ShopRefused,
  UnexpectedAnswer,
  WriteUnknown,
} from "../contracts.ts";
import { Route } from "../route.ts";
import type { ShopAnswer, ShopRequest } from "../route.ts";
import { afterWrite, failureOf } from "./web-sessions.ts";

const ShopError = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

/** The shop's own reason for a refusal, when it gives one. */
export const reasonOf = (body: unknown) => {
  const decoded = Schema.decodeUnknownOption(ShopError)(body);
  return decoded._tag === "Some"
    ? (decoded.value.message ?? decoded.value.code ?? "no reason given")
    : "no reason given";
};

export const codeOf = (body: unknown) => {
  const decoded = Schema.decodeUnknownOption(ShopError)(body);
  return decoded._tag === "Some" ? decoded.value.code : undefined;
};

/** A path with its ids (segments of six or more characters holding a digit) as :id. */
export const pathPattern = (path: string) =>
  path
    .split("/")
    .map((part) => (part.length >= 6 && /\d/u.test(part) ? ":id" : part))
    .join("/");

/** Put what a call is about on its wide event, under its area's name. */
export const noteOn =
  (area: string) => (fields: Readonly<Record<string, unknown>>) =>
    Effect.gen(function* noteOnEvent() {
      const log = yield* EvlogLogger;
      log.set({ [area]: fields });
    });

/** A request's route (ids as :id) and its answer's status on the wide event, with `also`. */
export const noteRoute = (
  request: { readonly method: string; readonly path: string },
  status: number,
  also: Readonly<Record<string, boolean>>
) =>
  Effect.gen(function* noteRouteOnEvent() {
    const log = yield* EvlogLogger;
    const route = `${request.method} ${pathPattern(request.path)}`;
    log.set({
      migros: {
        ...also,
        // Every request of the call, not only its last.
        asked: { [route]: status },
        route,
        status,
      },
    });
  });

/** Send, with the route's shape and the status on the wide event; any status comes back. */
export const exchange = (request: ShopRequest) =>
  Effect.gen(function* exchangeWithShop() {
    const route = yield* Route;
    const answer = yield* route.send(request);
    yield* noteRoute(request, answer.status, { guest: request.guest });
    return answer;
  });

/** What the shop names when it answers 404. */
export interface Missing {
  readonly what: string;
  readonly id: string;
}

/** A 2xx answer's body; 404 is NotFound when `missing` names what, any other ShopRefused. */
export const answered =
  (missing?: Missing) =>
  (answer: ShopAnswer): Effect.Effect<unknown, NotFound | ShopRefused> => {
    if (answer.status === 404 && missing !== undefined) {
      return Effect.fail(new NotFound(missing));
    }
    if (answer.status < 200 || answer.status >= 300) {
      return Effect.fail(
        new ShopRefused({
          reason: reasonOf(answer.body),
          status: answer.status,
        })
      );
    }
    return Effect.succeed(answer.body);
  };

/** Send, and pass a 2xx answer's body on; 404 is NotFound when `missing` names what. */
export const send = (request: ShopRequest, missing?: Missing) =>
  exchange(request).pipe(
    Effect.mapError(failureOf(request)),
    Effect.flatMap(answered(missing))
  );

/** Changes to the cart or a coupon. Order writes go through sendApproved. */
export const write = (
  request: ShopRequest,
  check: WriteUnknown["check"],
  missing?: Missing
) =>
  exchange(request).pipe(
    afterWrite(request, check),
    Effect.flatMap(answered(missing))
  );

/** The fields that did not fit, by name and by the kind of what stands there: never its words. */
const misfits = SchemaIssue.makeFormatterStandardSchemaV1();
/** Which entry of a list it was says nothing, and would name each of them. */
const ENTRY = /^\d+$/u;

/** What `web-sessions` puts in place of a value it takes for a credential. */
const WITHHELD = "[withheld]";

/** An answer comes as JSON; anything else stands for nothing. */
export const isJson = Schema.is(Schema.Json);

/** What stands where something else was expected, by its kind alone. */
export const kindOf = (value: Schema.Json | undefined) => {
  if (value === undefined) {
    return "missing";
  }
  if (Predicate.isString(value)) {
    return value === WITHHELD ? "withheld by web-sessions" : "text";
  }
  if (Predicate.isNumber(value)) {
    return "a number";
  }
  if (Predicate.isBoolean(value)) {
    return "yes or no";
  }
  if (Array.isArray(value)) {
    return "a list";
  }
  return value === null ? "null" : "an object";
};

const placesOf = (issue: SchemaIssue.Issue, body: Schema.Json | undefined) =>
  [
    ...new Set(
      misfits(issue).issues.flatMap(({ path }) => {
        const keys = (path ?? []).map(String);
        if (keys.length === 0) {
          return [];
        }
        let found = body;
        for (const key of keys) {
          const next = Predicate.hasProperty(found, key)
            ? found[key]
            : undefined;
          found = isJson(next) ? next : undefined;
        }
        const place = keys
          .map((key) => (ENTRY.test(key) ? "*" : key))
          .join(".");
        return [`${place}: ${kindOf(found)}`];
      })
    ),
  ].slice(0, 10);

/** Decode a body in the shape the route answers with. */
export const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    request: Pick<ShopRequest, "path"> & { readonly method: string }
  ) =>
  (body: unknown) =>
    Schema.decodeUnknownEffect(schema)(body, { errors: "all" }).pipe(
      // Never the issue's message: it quotes the answer, which holds the person's own data.
      Effect.mapError(({ issue }) => {
        const places = placesOf(issue, isJson(body) ? body : undefined);
        const at = places.length === 0 ? "" : ` (at ${places.join(", ")})`;
        return new UnexpectedAnswer({
          reason: `the answer is not in the shape this worker reads${at}`,
          route: `${request.method} ${request.path}`,
        });
      })
    );

/** Send and decode. */
export const ask = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  request: ShopRequest,
  schema: S,
  missing?: Missing
) => send(request, missing).pipe(Effect.flatMap(decode(schema, request)));

/** A read right after a write that worked: when it fails, the change is made all the same. */
export const afterwards = (check: WriteUnknown["check"]) =>
  Effect.mapError(() => new WriteUnknown({ check }));

/** A successful status alone does not identify the resulting order or cart. */
export const decodeWrite = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S,
  check: WriteUnknown["check"]
) =>
  flow(
    Schema.decodeUnknownEffect(schema),
    Effect.mapError(() => new WriteUnknown({ check }))
  );
