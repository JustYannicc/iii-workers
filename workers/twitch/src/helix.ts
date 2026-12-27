// One request to Helix through connect: sent in the account's turn (src/pace.ts), refused with its
// status when it is not 2xx, and at Twitch's limit holding the account until it resets.
import { request as connectRequest } from "connect/contracts";
import { statusMeant, unansweredMeant } from "connect/service";
import { ServiceRefused, ServiceUnavailable } from "connect/service-contract";
import { Clock, Effect } from "effect";
import type { Schema, Types } from "effect";
import { call, EvlogLogger } from "iii-effect";

import { holdUntil, paced } from "./pace.ts";
import { service } from "./service.ts";

/** One request to Helix, as a function sends it. */
export interface Helix {
  readonly account?: string | undefined;
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly query?:
    | Readonly<Record<string, string | number | boolean | undefined>>
    | undefined;
  readonly body?: Schema.Json | undefined;
}

/** A query as connect takes it: each value as text, those not given left out. */
const queryOf = (query: NonNullable<Helix["query"]>) =>
  Object.fromEntries(
    Object.entries(query).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)] as const]
    )
  );

// Twitch's limit is one of requests a minute. An odd Ratelimit-Reset, such as one in milliseconds,
// would hold the account for years.
const MOST_HOLD_MS = 10 * 60_000;

/**
 * When Twitch's limit resets, from its Ratelimit-Reset header (seconds since 1970), if it says: ten
 * minutes from now at most.
 */
const resetOf = (headers: Readonly<Record<string, string>>, now: number) => {
  const value = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === "ratelimit-reset"
  )?.[1];
  const seconds = Number(value);
  return value === undefined || !Number.isSafeInteger(seconds) || seconds < 0
    ? undefined
    : Math.min(seconds * 1000, now + MOST_HOLD_MS);
};

/**
 * Sends one request to Helix through connect, in the account's turn (src/pace.ts), and answers its
 * body. An answer that is not 2xx is ServiceRefused with its status and connect's words for it,
 * never Twitch's own, which may echo what the request carried; at Twitch's limit (429) the
 * account's next request waits until the limit resets, and the reason says when.
 */
export const send = (input: Helix) =>
  Effect.gen(function* sending() {
    yield* paced(input.account);
    const log = yield* EvlogLogger;
    const asked: Types.Mutable<typeof connectRequest.input.Type> = {
      method: input.method,
      path: input.path,
      service: service.id,
    };
    if (input.account !== undefined) {
      asked.account = input.account;
    }
    if (input.body !== undefined) {
      asked.body = input.body;
    }
    if (input.query !== undefined) {
      asked.query = queryOf(input.query);
    }
    const response = yield* call(connectRequest, asked, {
      reads: input.method === "GET",
    }).pipe(
      Effect.catchTags({
        // Connect is not running, or did not answer in time: nothing a caller can fix.
        CallFailed: (failure) =>
          Effect.fail(
            new ServiceUnavailable({
              reason:
                input.method === "GET"
                  ? `connect did not answer: ${failure.message}`
                  : unansweredMeant(failure, input.method),
              service: service.id,
            })
          ),
        // A path connect refuses, or the service not being registered, is a fault in the worker.
        // Connect refuses this to a worker that may not send for the service, and this one is the
        // service's own: a fault, as in connect's kit.
        NotOwner: Effect.die,
        RequestRefused: Effect.die,
        UnknownService: Effect.die,
      })
    );
    log.set({ twitch: { status: response.status } });
    if (response.status === 429) {
      const reset = resetOf(
        response.headers ?? {},
        yield* Clock.currentTimeMillis
      );
      if (reset !== undefined) {
        holdUntil(input.account, reset);
      }
      return yield* new ServiceRefused({
        reason: `${statusMeant(429)}${reset === undefined ? "" : `; Twitch's limit resets at ${new Date(reset).toISOString()}`}`,
        service: service.service.name,
        status: 429,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* new ServiceRefused({
        reason: statusMeant(response.status, input.method, response.headers),
        service: service.service.name,
        status: response.status,
      });
    }
    return response.body;
  });
