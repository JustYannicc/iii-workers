import { Buffer } from "node:buffer";

import { Effect, Redacted } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { requireKeyDestination } from "../destinations.ts";
import { HistoryIdKey, HistoryIdSecretName } from "../environment.ts";
import { HistoryReadFailure } from "../history-contract.ts";
import type { Instance } from "../settings.ts";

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

/** Resolve the HMAC key only after its name is allowed for this history destination. */
export const resolveHistoryIdKeyIfConfigured = (
  instance: string,
  history: NonNullable<Instance["history"]>
) =>
  Effect.gen(function* idKey() {
    const name = yield* HistoryIdSecretName;
    if (name !== undefined) {
      if (!secretName.test(name)) {
        return yield* new HistoryReadFailure({
          message:
            "GATEWAY_HISTORY_ID_SECRET must name a secrets entry using letters, digits, dots, underscores or hyphens.",
        });
      }
      yield* requireKeyDestination(
        instance,
        "history",
        history.url,
        `secret://${name}`
      );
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

export const resolveHistoryIdKey = (
  instance: string,
  history: NonNullable<Instance["history"]>
) =>
  resolveHistoryIdKeyIfConfigured(instance, history).pipe(
    Effect.flatMap((key) =>
      key === undefined ? Effect.fail(missingKey()) : Effect.succeed(key)
    )
  );
