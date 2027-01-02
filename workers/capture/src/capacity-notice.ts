// A slow queue must hold up neither the writer nor a device waiting for a refusal.
import { Clock, Effect, Semaphore } from "effect";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

import { storageAdvice } from "./capacity.ts";

const day = 86_400_000;
// Weeks start on Monday UTC. The Unix epoch was a Thursday.
const weekOf = (now: number) => Math.floor((now + 3 * day) / (7 * day));

const warning = (kind: string, title: string) => {
  // Coalesce simultaneous retries. The queue remembers the ID across restarts.
  const sending = Semaphore.makeUnsafe(1);
  return Effect.gen(function* tellOfCapacity() {
    if (yield* deviceTakesNotices) {
      const week = weekOf(yield* Clock.currentTimeMillis);
      yield* noticeToDevice({
        body: storageAdvice,
        deliveryId: `capture-storage-${kind}-${week}`,
        title,
        urgency: "normal",
      });
    }
  }).pipe(sending.withPermitsIfAvailable(1), Effect.forkDetach);
};

export const warnNearlyFull = warning(
  "near",
  "Capture storage is at least 90% full"
);
export const warnFull = warning(
  "full",
  "Capture couldn’t save a note because it would exceed the storage limit"
);
