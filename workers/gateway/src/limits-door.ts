// `GET /v1/iii/limits` at the front door: the caller's read of the pool behind it. The door answers
// it itself, from the gateway's own reading; nothing under `/v1/iii` is relayed. The key is checked
// by the proxy on `/v1/models` on every read, and nothing of it is logged or kept but its digest.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import { invalidKeyHeader } from "./cap-keys.ts";
import type { KeyCap } from "./cap-settings.ts";
import { capSummary } from "./cap-state.ts";
import { checkKey, clientKeyOf, keyGuard } from "./limits-keys.ts";
import type { KeyLimits } from "./limits-keys.ts";
import { limitsAnswer, REFRESH_MS } from "./limits-read.ts";
import type { LimitsAnswer } from "./limits-read.ts";
import { poolHolder, refreshPool } from "./limits-reading.ts";
import type { ReadingTiming } from "./limits-reading.ts";
import { pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";

export const LIMITS_PATH = "/v1/iii/limits";

export type LimitsTiming = KeyLimits & ReadingTiming;

export const LIMITS_TIMING: LimitsTiming = {
  activeMs: 5 * 60_000,
  perMinute: 60,
  refreshMs: REFRESH_MS,
  refusedMs: 10_000,
};

/** What the door tells a caller to wait when the proxy did not answer `/v1/models`. */
const UNCHECKED_RETRY_SECONDS = 10;

const reply = (
  res: ServerResponse,
  status: number,
  body: LimitsAnswer | { readonly error: string },
  headers: Readonly<Record<string, string>> = {}
) => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(text)),
    "content-type": "application/json",
    ...headers,
  });
  res.end(text);
};

const refusal = (
  res: ServerResponse,
  status: number,
  why: string,
  headers: Readonly<Record<string, string>> = {}
) => {
  reply(res, status, { error: `front door: ${why}` }, headers);
};

const missing = (res: ServerResponse) => {
  refusal(res, 404, "nothing is served here under /v1/iii");
};

/**
 * The route, with its reading kept fresh on the gateway's own timer for as long as the front door
 * runs. `answer` takes any request in the reserved segment.
 */
export const limitsDoor = (
  timing: LimitsTiming,
  caps: ReadonlyMap<string, KeyCap>
) =>
  Effect.gen(function* limitsRoute() {
    const run = Effect.runPromiseWith(yield* Effect.context<IIIWorker>());
    const holder = poolHolder();
    const guard = keyGuard(timing);
    yield* refreshPool(holder, timing);

    const read = async (
      req: IncomingMessage,
      res: ServerResponse,
      target: Target | undefined
    ) => {
      if (caps.size > 0 && invalidKeyHeader(req)) {
        refusal(res, 400, "invalid client key");
        return;
      }
      const key = clientKeyOf(req);
      if (key === undefined) {
        refusal(
          res,
          401,
          "a client key is required (Authorization: Bearer … or x-api-key)"
        );
        return;
      }
      const entry = caps.get(key.digest);
      if (entry !== undefined && entry.showPoolLimits !== true) {
        missing(res);
        return;
      }
      if (target === undefined) {
        refusal(res, 503, "no instance takes traffic", {
          "retry-after": String(UNCHECKED_RETRY_SECONDS),
        });
        return;
      }
      const admission = guard.admit(key.digest, Date.now());
      if (admission === "refused") {
        refusal(res, 401, "the proxy refused this key");
        return;
      }
      if (admission !== "check") {
        refusal(res, 429, admission.why, {
          "retry-after": String(admission.wait),
        });
        return;
      }
      const check = await Effect.runPromise(
        checkKey(target, key, req.headers["user-agent"])
      );
      if (check === "refused") {
        guard.refuse(key.digest, Date.now());
        refusal(res, 401, "the proxy refused this key");
        return;
      }
      if (check === "unavailable") {
        refusal(res, 503, "the proxy did not answer for this key", {
          "retry-after": String(UNCHECKED_RETRY_SECONDS),
        });
        return;
      }
      const cap =
        entry === undefined
          ? undefined
          : await run(capSummary(entry).pipe(Effect.orElseSucceed(() => null)));
      if (cap === null) {
        refusal(res, 503, "the daily cap could not be read", {
          "retry-after": String(UNCHECKED_RETRY_SECONDS),
        });
        return;
      }
      const now = Date.now();
      holder.asked(now);
      const reading = holder.latest();
      const outcome = limitsAnswer(
        reading?.instance === target.instance ? reading : undefined,
        check.visible,
        now,
        timing.refreshMs
      );
      if ("answer" in outcome) {
        reply(
          res,
          200,
          cap === undefined ? outcome.answer : { ...outcome.answer, cap }
        );
        return;
      }
      refusal(res, 503, "no fresh reading of the pool yet", {
        "retry-after": String(outcome.retryAfterSeconds),
      });
    };

    return {
      answer: (
        req: IncomingMessage,
        res: ServerResponse,
        target: Target | undefined
      ) => {
        // No body is read: whatever came is drained.
        req.resume();
        if (pathOf(req.url) !== LIMITS_PATH) {
          missing(res);
          return;
        }
        if (req.method !== "GET") {
          refusal(res, 405, "the limits are read with GET", { allow: "GET" });
          return;
        }
        read(req, res, target).catch(() => {
          if (!res.headersSent) {
            refusal(res, 500, "the limits could not be read");
          }
        });
      },
    };
  });
