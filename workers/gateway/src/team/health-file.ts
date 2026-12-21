import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import path from "node:path";

import { Clock, Effect, Schema } from "effect";

const timestamp = Schema.Int.check(Schema.isGreaterThan(0));
const Reading = Schema.Union([
  Schema.Struct({ checkedAt: timestamp, healthy: Schema.Boolean }),
  Schema.Struct({ checkedAt: timestamp, expiredPending: Schema.Boolean }),
]);
const decode = Schema.decodeUnknownOption(Reading);

export const publish = (
  file: string | undefined,
  reading: typeof Reading.Type,
  fresh?: () => boolean
) => {
  // Strip extra properties before writing the supervisor's two-field sample.
  const sample = decode(reading);
  if (
    file === undefined ||
    !path.isAbsolute(file) ||
    sample._tag === "None" ||
    ("healthy" in reading && "expiredPending" in reading)
  ) {
    return Effect.succeed(false);
  }
  return Effect.tryPromise({
    try: async (signal) => {
      const temporary = `${file}.${randomUUID()}`;
      const handle = await open(temporary, "wx", 0o600);
      try {
        try {
          await handle.writeFile(JSON.stringify(sample.value), {
            signal,
          });
        } finally {
          await handle.close();
        }
        signal.throwIfAborted();
        if (fresh?.() === false) {
          return false;
        }
        await rename(temporary, file);
        return true;
      } finally {
        await rm(temporary, { force: true });
      }
    },
    catch: () => "unavailable" as const,
  }).pipe(Effect.orElseSucceed(() => false));
};

// Use one reporter per generation, serially after each committed flush.
// Unknown readings leave the last file to expire. Once a pending delivery
// has expired, later flushes cannot restore it, even if the first write fails.
export const usageReporter = (
  expired: Effect.Effect<boolean | undefined>,
  file?: string,
  fresh?: () => boolean
) => {
  let last: number | undefined;
  let expiredPending = false;
  let notified = false;
  return Effect.gen(function* report() {
    const sample = yield* expired;
    if (sample === undefined) {
      return;
    }
    expiredPending ||= sample;
    const checkedAt = yield* Clock.currentTimeMillis;
    if (
      last !== undefined &&
      checkedAt >= last &&
      checkedAt - last < 30_000 &&
      (!expiredPending || notified)
    ) {
      return;
    }
    if (yield* publish(file, { checkedAt, expiredPending }, fresh)) {
      last = checkedAt;
      notified = expiredPending;
    }
  });
};
