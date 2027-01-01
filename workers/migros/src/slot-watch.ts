import { Clock, Effect, Schema } from "effect";
import type { Layer } from "effect";
import type { EvlogLogger, IIIWorker } from "iii-effect";
import { watching, quotaPerAccount } from "iii-effect-adapters/watch";
import type { LookFailure, Seen } from "iii-effect-adapters/watch";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { onAccountRemoved } from "./contracts.ts";
import type { Failure } from "./contracts.ts";
import { slotState, slotWatch } from "./contracts/slot-watch.ts";
import type { SlotState, WatchedSlots } from "./contracts/slot-watch.ts";
import { webService } from "./migros/service.ts";
import type { Route } from "./route.ts";
import { settings } from "./settings.ts";
import { afterDays, slotsOf, today } from "./slots.ts";
import { sweepOldWatches } from "./store.ts";

// Resolve the defaults before the adapter groups watches and stores the thing.
const withAccount = (input: WatchedSlots) =>
  Effect.gen(function* nameWatch() {
    const thing = {
      ...input,
      days: input.days ?? 3,
      from: input.from ?? (yield* today),
    };
    if (thing.account === undefined && thing.zip !== undefined) {
      return { owner: undefined, thing };
    }
    const found = yield* webService.find(thing.account).pipe(
      Effect.mapError(({ _tag }) => ({ message: _tag })),
      // Connect may not have registered the service yet at startup.
      Effect.catchDefect(() =>
        Effect.fail({ message: "Connect could not resolve the account" })
      )
    );
    return {
      owner: ownerOf(found),
      thing: { ...thing, account: found.account },
    };
  });

// Health outlives the call. Never keep a message from the shop, a path or an address.
const failureOf = (failure: Failure): LookFailure => {
  const message = failure._tag;
  switch (failure._tag) {
    case "RateLimited": {
      return { message, retry_after: failure.retryAfterSeconds, status: 429 };
    }
    case "ShopRefused": {
      return {
        message: `${message} (${failure.status})`,
        status: failure.status,
      };
    }
    case "NeedsAnotherRoute": {
      return { _tag: "ServiceUnavailable", message };
    }
    case "NeedsPerson":
    case "NotFound":
    case "UnexpectedAnswer": {
      return { message };
    }
    default: {
      return failure satisfies never;
    }
  }
};

/** What a look and naming its account need between them. */
type Needs =
  | EvlogLogger
  | IIIWorker
  | Layer.Success<typeof settings.layer>
  | Route;

const look = (
  thing: WatchedSlots
): Effect.Effect<Seen<SlotState>, LookFailure, Needs> =>
  Effect.gen(function* readSlots() {
    const now = yield* today;
    const version = String(yield* Clock.currentTimeMillis);
    if (thing.from === undefined || thing.days === undefined) {
      return yield* Effect.fail({ message: "Missing slot dates" });
    }
    if (now >= afterDays(thing.from, thing.days)) {
      return { snapshot: { ended: true, slots: [] }, version };
    }
    if (!(yield* settings.get).watch) {
      return yield* Effect.fail<LookFailure>({
        _tag: "ServiceUnavailable",
        message: "Slot checks are off",
      });
    }
    const found = yield* slotsOf(thing).pipe(Effect.mapError(failureOf));
    // A partial list would announce previously hidden slots as new.
    const snapshot = yield* Schema.decodeUnknownEffect(slotState)({
      ended: false,
      slots: found.map(({ end, id, start }) => ({ end, id, start })),
    }).pipe(Effect.mapError(() => ({ message: "UnexpectedAnswer" })));
    return { snapshot, version };
  });

const key = ({ id, start, end }: SlotState["slots"][number]) =>
  `${id} ${start} ${end}`;

export const slotWatching = watching({
  contract: slotWatch,
  done: ({ ended }) => (ended ? "range_ended" : undefined),
  every: settings.get.pipe(
    Effect.map(({ watchMinutes }) => `${watchMinutes} minutes` as const)
  ),
  look,
  news: (told, now) => {
    const known = new Set(told.slots.map(key));
    return now.slots.some((slot) => !known.has(key(slot)))
      ? ["slot_opened"]
      : [];
  },
  quota: quotaPerAccount(),
  withAccount,
});

export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  expire: sweepOldWatches,
  kept: [slotWatching.kept],
  service: webService.service,
});
