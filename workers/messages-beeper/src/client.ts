// Beeper Desktop's API, one request at a time through connect, as the connected Beeper account.
// Connect adds the token and sends it only to the account's address; this worker never holds
// it. Connect's failures become the messages model's.
// https://developers.beeper.com/desktop-api
import { Effect, Schema } from "effect";
import { BackendUnavailable, notSupported, Refused } from "messages/backend";
import type { ROUTE_LEAD } from "messages/backend";

import { service } from "./service.ts";

export const BACKEND = "beeper";

export interface Request {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Under the address, starting with /v1/; with `params`, a template whose values go in params. */
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<
    Record<string, string | number | boolean | undefined>
  >;
  readonly body?: unknown;
}

/** Connect's failures in the words of the messages model, each saying what to do. */
const settle = (failure: typeof service.Failure.Type) => {
  if (failure._tag === "AccountNotFound") {
    return new BackendUnavailable({
      backend: BACKEND,
      reason: `no Beeper account is connected: link one at ${failure.sign_in_url} with Beeper Desktop's address and where its access token is kept`,
    });
  }
  if (failure._tag === "SignInRequired") {
    return new BackendUnavailable({
      backend: BACKEND,
      reason: `the Beeper account needs a person (${failure.reason}): ${failure.sign_in_url}`,
    });
  }
  if (failure._tag === "ServiceUnavailable") {
    return new BackendUnavailable({
      backend: BACKEND,
      reason: `Beeper Desktop could not be reached: is it running, with its API on? (${failure.reason})`,
    });
  }
  if (failure._tag === "ServiceRefused") {
    return new Refused({
      backend: BACKEND,
      reason: failure.reason,
      status: failure.status,
    });
  }
  // An answer too large, or one that could not be read.
  return new Refused({ backend: BACKEND, reason: failure.message });
};

/** One request; the answer's body. */
export const send = (request: Request) =>
  service.send(request).pipe(Effect.mapError(settle));

/** One request whose answer is decoded with `schema`; an answer that does not fit is `Refused`. */
export const json = <A, I>(request: Request, schema: Schema.Codec<A, I>) =>
  send(request).pipe(
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(schema)(body).pipe(
        Effect.mapError(
          () =>
            new Refused({
              backend: BACKEND,
              reason:
                "Beeper Desktop answered in a shape this version does not know",
            })
        )
      )
    )
  );

/** A request that answers nothing worth keeping. */
export const done = (request: Request) =>
  send(request).pipe(Effect.as({ done: true as const }));

/** A file as it is, base64. Larger than connect hands on: `Refused`. */
export const download = (request: Request) =>
  service.download(request).pipe(Effect.mapError(settle));

/** A path part, encoded: chat ids hold `!`, `:` and `#`. */
export const part = (value: string) => encodeURIComponent(value);

/**
 * Refuses an operation: the route that does it (`another_route`), or why the network cannot
 * (`not_possible`), for the chat's or account's network when known.
 */
export const refuse = (
  operation: string,
  route: keyof typeof ROUTE_LEAD,
  why: string,
  network?: string
) =>
  Effect.fail(
    notSupported({ backend: BACKEND, network, operation, route, why })
  );
