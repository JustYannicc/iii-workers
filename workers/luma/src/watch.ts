// What is watched, looking now, the scheduled look, and luma::on-change itself.
import { Clock, Effect } from "effect";
import { EvlogLogger, implement, failureName, failureKind } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import { sweepAlerts } from "./alert-state.ts";
import { changesObserved } from "./alerts.ts";
import {
  addWatch,
  check,
  listWatches,
  onChange,
  removeWatch,
} from "./contracts.ts";
import type { Watch } from "./contracts.ts";
import { editWatches, lookIfDue, lookNow } from "./look.ts";
import { stores, unavailable } from "./record.ts";
import { store } from "./routes.ts";
import { settings } from "./settings.ts";

export const addWatchLive = implement(addWatch, ({ id, note }) =>
  Effect.gen(function* adding() {
    const made: Watch = {
      added_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      id,
      kind: "calendar",
      note: note ?? null,
    };
    const { after } = yield* editWatches((list) =>
      Effect.succeed(list.some((w) => w.id === id) ? list : [...list, made])
    );
    const watch = after.find((w) => w.id === id) ?? made;
    (yield* EvlogLogger).set({ luma: { already: watch !== made, watch: id } });
    const notice = (yield* changesObserved)
      ? null
      : "Nobody is told of changes for now. Observe luma::on-change or turn on alerts.on and set alerts.interests for public events.";
    return { watch, notice };
  }).pipe(Effect.mapError(unavailable))
);

// What was seen of it is forgotten by the next look, which no longer reads it.
export const removeWatchLive = implement(removeWatch, ({ id }) =>
  Effect.gen(function* removing() {
    const { before } = yield* editWatches((list) =>
      Effect.succeed(
        list.some((w) => w.id === id) ? list.filter((w) => w.id !== id) : list
      )
    );
    (yield* EvlogLogger).set({ luma: { watch: id } });
    const watch = before.find((w) => w.id === id) ?? null;
    return { removed: watch !== null, watch };
  }).pipe(Effect.mapError(unavailable))
);

export const listWatchesLive = implement(listWatches, () =>
  Effect.gen(function* listing() {
    const { lastCheck, watchList } = yield* stores;
    const { hostAccounts } = yield* settings.get;
    return {
      hosted:
        hostAccounts.length > 0
          ? hostAccounts
          : ["default account, if connected"],
      last_check: yield* lastCheck.get,
      watches: yield* watchList.get,
    };
  }).pipe(Effect.mapError(unavailable))
);

export const checkLive = implement(check, () => lookNow);

/** luma::on-change's own handler: observers get the change; the worker records it and returns it. */
export const onChangeLive = implement(onChange, (change) =>
  Effect.gen(function* changed() {
    (yield* EvlogLogger).set({
      luma: {
        change: change.kind,
        event: change.event.id,
        source: change.source.kind,
      },
    });
    return change;
  })
);

/** A scheduled look that failed as a whole (the state worker away): said, and tried next minute. */
const warnLookFailed = (failure: { readonly _tag: string }) =>
  Effect.logWarning(`luma: a scheduled look failed: ${failureName(failure)}`);

/**
 * Every minute the engine's cron asks; a look runs when checkEveryMinutes have passed since the
 * last, so changing the setting takes effect without a restart. Missed minutes are not caught up:
 * the next look compares with the last one and finds what changed meanwhile.
 */
export const tick = schedule(
  {
    cron: "* * * * *",
    description:
      "Looks for changes to raise as luma::on-change while observed, when checkEveryMinutes have passed.",
    // The engine calls it; iii-permissions.yaml denies it to agents.
    id: `${manifest.name}::watch::tick`,
  },
  () =>
    Effect.gen(function* ticking() {
      const { checkEveryMinutes } = yield* settings.get;
      if (checkEveryMinutes > 0 && (yield* changesObserved)) {
        yield* lookIfDue(
          (last, now) =>
            last === null ||
            now - Date.parse(last) >= checkEveryMinutes * 60_000 - 5000
        );
      }
      // Expired alert receipts and quotes are forgotten every quarter hour, apart from
      // the look: a sweep that fails is said, and never stops a look.
      if (new Date(yield* Clock.currentTimeMillis).getUTCMinutes() % 15 === 0) {
        yield* sweepAlerts.pipe(
          Effect.catch(() =>
            Effect.logWarning("luma: could not prune alert history")
          )
        );
        yield* store
          .sweep(50)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                `luma: forgetting expired quotes failed: ${failureKind(cause)}`
              )
            )
          );
      }
    }).pipe(Effect.catch(warnLookFailed))
);
