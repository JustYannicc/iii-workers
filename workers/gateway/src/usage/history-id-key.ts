import { Buffer } from "node:buffer";

import { Effect, Redacted } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { AllowedDestinations } from "../destinations.ts";
import type { Destinations } from "../destinations.ts";
import { HistoryIdKey, HistoryIdSecretName } from "../environment.ts";
import { HistoryReadFailure } from "../history-contract.ts";

const secretName = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u;
const missingKey = () =>
  new HistoryReadFailure({
    message:
      "Set GATEWAY_HISTORY_ID_KEY or GATEWAY_HISTORY_ID_SECRET to use usage history.",
  });

const decodeHistoryKey = (value: string, source: string) => {
  if (!/^[0-9a-f]{64}$/iu.test(value)) {
    return Effect.fail(
      new HistoryReadFailure({
        message: `${source} must contain a 32-byte history key encoded as 64 hexadecimal characters.`,
      })
    );
  }
  return Effect.succeed(Redacted.make(Buffer.from(value, "hex")));
};

/** Whether any destination may be sent this secret: management, history or traffic, on any instance. */
const sendable = (destinations: Destinations, name: string) =>
  [...destinations.values()].some(
    (allowed) =>
      allowed.trafficSecret === name ||
      allowed.management?.socketSecret === name ||
      [allowed.management, allowed.history].some(
        (route) => route?.secrets.includes(name) === true
      )
  );

/**
 * Resolve the HMAC key, which never leaves the gateway. Its secret has one purpose: a name that
 * GATEWAY_INSTANCES also lets some destination receive is refused before anything is resolved,
 * so no setting can send the key upstream (requireKeyDestination refuses it as well).
 */
export const resolveHistoryIdKeyIfConfigured = () =>
  Effect.gen(function* idKey() {
    const name = yield* HistoryIdSecretName;
    if (name !== undefined) {
      if (!secretName.test(name)) {
        return yield* new HistoryReadFailure({
          message:
            "GATEWAY_HISTORY_ID_SECRET must name a secrets entry using letters, digits, dots, underscores or hyphens.",
        });
      }
      if (sendable(yield* AllowedDestinations, name)) {
        return yield* new HistoryReadFailure({
          message:
            "GATEWAY_HISTORY_ID_SECRET names a secret GATEWAY_INSTANCES lets a destination receive. The history key is local only: list it in no instance's secrets.",
        });
      }
      const resolved = yield* resolveSecret(`secret://${name}`).pipe(
        Effect.mapError(
          () =>
            new HistoryReadFailure({
              message: "The history identifier secret could not be resolved.",
            })
        )
      );
      return yield* decodeHistoryKey(
        Redacted.value(resolved),
        "GATEWAY_HISTORY_ID_SECRET"
      );
    }
    const key = yield* HistoryIdKey;
    return key;
  });

export const resolveHistoryIdKey = () =>
  resolveHistoryIdKeyIfConfigured().pipe(
    Effect.flatMap((key) =>
      key === undefined ? Effect.fail(missingKey()) : Effect.succeed(key)
    )
  );
