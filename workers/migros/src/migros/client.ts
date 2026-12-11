// One request to the shop, its answer checked and decoded, and what it was about on the wide
// event. Only the route's name and the status go on the event: never a body, which holds the
// person's own data.
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { NotFound, ShopRefused, UnexpectedAnswer } from "../contracts.ts";
import { Route } from "../route.ts";
import type { ShopRequest } from "../route.ts";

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
const shapeOf = (path: string) =>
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

/** Send, with the route's shape and the status on the wide event; any status comes back. */
export const exchange = (request: ShopRequest) =>
  Effect.gen(function* exchangeWithShop() {
    const route = yield* Route;
    const log = yield* EvlogLogger;
    const answer = yield* route.send(request);
    log.set({
      migros: {
        route: `${request.method} ${shapeOf(request.path)}`,
        guest: request.guest,
        status: answer.status,
      },
    });
    return answer;
  });

/** Send, and pass a 2xx answer's body on; 404 is NotFound when `missing` names what. */
export const send = (
  request: ShopRequest,
  missing?: { readonly what: string; readonly id: string }
) =>
  Effect.gen(function* sendToShop() {
    const answer = yield* exchange(request);
    if (answer.status === 404 && missing !== undefined) {
      return yield* new NotFound(missing);
    }
    if (answer.status < 200 || answer.status >= 300) {
      return yield* new ShopRefused({
        reason: reasonOf(answer.body),
        status: answer.status,
      });
    }
    return answer.body;
  });

/** Decode a body in the shape the route answers with. */
export const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    request: ShopRequest
  ) =>
  (body: unknown) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(
      // Never the issue's message: it quotes the answer, which holds the person's own data.
      Effect.mapError(
        () =>
          new UnexpectedAnswer({
            reason: "the answer is not in the shape this worker reads",
            route: `${request.method} ${request.path}`,
          })
      )
    );

/** Send and decode. */
export const ask = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  request: ShopRequest,
  schema: S,
  missing?: { readonly what: string; readonly id: string }
) => send(request, missing).pipe(Effect.flatMap(decode(schema, request)));
