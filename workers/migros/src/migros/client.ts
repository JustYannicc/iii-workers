// One request to the shop, its answer checked and decoded, and what it was about on the wide
// event. Only the route's name and the status go on the event: never a body, which holds the
// person's own data.
import { Effect, Schema, SchemaIssue } from "effect";
import { EvlogLogger } from "iii-effect";

import { NotFound, ShopRefused, UnexpectedAnswer } from "../contracts.ts";
import { Route } from "../route.ts";
import type { ShopAnswer, ShopRequest } from "../route.ts";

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
  exchange(request).pipe(Effect.flatMap(answered(missing)));

/** The fields that did not fit, by name alone: never the answer's own words. */
const misfits = SchemaIssue.makeFormatterStandardSchemaV1();
/** Which entry of a list it was says nothing, and would name each of them. */
const ENTRY = /^\d+$/u;
const placesOf = (issue: SchemaIssue.Issue) =>
  [
    ...new Set(
      misfits(issue).issues.map(({ path }) =>
        (path ?? [])
          .map(String)
          .map((key) => (ENTRY.test(key) ? "*" : key))
          .join(".")
      )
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
        const places = placesOf(issue).filter((place) => place !== "");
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
