// The history's functions: record, list, get, correct, forget, import; each change raised as
// watching::on-watch. Nobody observing is fine; a raise that fails is logged, never the call's.
import { Clock, Duration, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { call, EvlogLogger, implement, raise as raiseEvent } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  correct,
  describeForget,
  forget,
  getPlay,
  HistoryUnavailable,
  importHistory,
  listHistory,
  NoProvider,
  NoSuchPlay,
  NotThatPlay,
  onWatch,
  record,
} from "./contracts.ts";
import type { WatchChange } from "./contracts.ts";
import { forgetting } from "./history.contracts.ts";
import { providerContracts } from "./provider.ts";
import { recordPlay } from "./record.ts";
import { settings } from "./settings.ts";
import { ServiceFailed } from "./shapes.ts";
import {
  byId,
  correctPlay,
  forgetPlay,
  listPlays,
  toEvent,
  unavailable,
} from "./store.ts";
import {
  budgets,
  leftOf,
  offered,
  recoded,
  versionOf,
  versionProblem,
} from "./version.ts";

const asUnavailable = Effect.mapError(unavailable);

/** Tells observers; a raise that fails is said on the call's wide event with the engine's code. */
const raise = (change: WatchChange) =>
  change.change === "unchanged"
    ? Effect.void
    : raiseEvent(onWatch, change).pipe(
        Effect.asVoid,
        Effect.catchTag("CallFailed", ({ code, message }) =>
          Effect.gen(function* notRaised() {
            (yield* EvlogLogger).set({ not_raised: { [onWatch.id]: code } });
            yield* Effect.logWarning(
              `${onWatch.id} was not raised (${code}): ${message}`
            );
          })
        )
      );

export const onWatchLive = implement(onWatch, (change) =>
  Effect.gen(function* onWatchHandler() {
    const log = yield* EvlogLogger;
    log.set({ watching: { change: change.change, play: change.event.id } });
    return change;
  })
);

export const recordLive = implement(record, ({ account, source, ...play }) =>
  Effect.gen(function* recordHandler() {
    const log = yield* EvlogLogger;
    const { finished_fraction, merge_minutes } = yield* settings.get;
    log.set({ watching: { item: play.item.id, service: play.item.service } });
    const recorded = yield* recordPlay({
      account,
      finishedFraction: finished_fraction,
      mergeMinutes: merge_minutes,
      play,
      source: source ?? "live",
    });
    const event = yield* toEvent(recorded.row).pipe(asUnavailable);
    const change: WatchChange = { change: recorded.change, event };
    log.set({
      watching: {
        change: change.change,
        forgotten: recorded.forgotten,
        play: event.id,
      },
    });
    yield* raise(change);
    return change;
  })
);

export const listHistoryLive = implement(listHistory, (input) =>
  Effect.gen(function* listHandler() {
    const log = yield* EvlogLogger;
    const { item_id: itemId, limit, ...rest } = input;
    const { next, page } = yield* listPlays({
      ...rest,
      ...(itemId === undefined ? {} : { itemId }),
      limit: limit ?? 50,
    });
    const events = yield* Effect.all(
      page.map((row) => toEvent(row).pipe(asUnavailable))
    );
    log.set({ watching: { count: events.length, service: input.service } });
    return { events, next_cursor: next };
  })
);

const found = (id: string) =>
  byId(id).pipe(
    Effect.flatMap((row) =>
      row === undefined || row.forgotten === 1
        ? Effect.fail(new NoSuchPlay({ id }))
        : Effect.succeed(row)
    )
  );

export const getPlayLive = implement(getPlay, ({ id }) =>
  Effect.gen(function* getHandler() {
    const log = yield* EvlogLogger;
    log.set({ watching: { play: id } });
    return yield* found(id).pipe(
      Effect.flatMap((row) => toEvent(row).pipe(asUnavailable))
    );
  })
);

export const correctLive = implement(correct, ({ id, ...correction }) =>
  Effect.gen(function* correctHandler() {
    const log = yield* EvlogLogger;
    log.set({ watching: { corrected: Object.keys(correction), play: id } });
    const sql = yield* SqlClient.SqlClient;
    // Read and write in one transaction, so a play being recorded meanwhile is not undone, and
    // a correction that changes nothing (the same one twice) is not raised.
    const { before, changed } = yield* sql
      .withTransaction(
        Effect.flatMap(found(id), (row) =>
          Effect.map(correctPlay(row, correction), (after) => ({
            before: row,
            changed: after,
          }))
        )
      )
      .pipe(
        Effect.mapError((error) =>
          error instanceof NoSuchPlay || error instanceof HistoryUnavailable
            ? error
            : unavailable(error)
        )
      );
    const event = yield* toEvent(changed).pipe(asUnavailable);
    if (JSON.stringify(before) !== JSON.stringify(changed)) {
      yield* raise({ change: "corrected", event });
    }
    return event;
  })
);

export const forgetLive = implement(forget, (input) =>
  Effect.gen(function* forgetHandler() {
    const { id, started_at_now, title_now } = input;
    const log = yield* EvlogLogger;
    log.set({ watching: { play: id } });
    yield* requirePersonApproval(forget);
    const sql = yield* SqlClient.SqlClient;
    // Read and write in one transaction, so two forgets of one play raise it once.
    const row = yield* sql
      .withTransaction(
        found(id).pipe(
          Effect.filterOrFail(
            (play) =>
              play.item.title === title_now &&
              Date.parse(play.started_at) === Date.parse(started_at_now),
            () => new NotThatPlay({ id })
          ),
          Effect.tap(() => forgetPlay(id))
        )
      )
      .pipe(
        Effect.mapError((error) =>
          error instanceof NoSuchPlay ||
          error instanceof NotThatPlay ||
          error instanceof HistoryUnavailable
            ? error
            : unavailable(error)
        )
      );
    const event = yield* toEvent(row).pipe(asUnavailable);
    yield* raise({ change: "forgotten", event });
    return { id };
  })
);

export const describeForgetLive = implementDescription(
  describeForget,
  forgetting.line
);

export const importHistoryLive = implement(
  importHistory,
  ({ account, most, service, since }) =>
    Effect.gen(function* importHandler() {
      const log = yield* EvlogLogger;
      const { finished_fraction, merge_minutes } = yield* settings.get;
      const contract = providerContracts(service).history;
      // Only a service on the layer's contract version is asked, as for every other call.
      const { service_timeout_seconds } = yield* settings.get;
      const { totalMs, versionMs } = budgets(service_timeout_seconds);
      const startMs = yield* Clock.currentTimeMillis;
      const spoken = yield* versionOf(service, versionMs);
      // Each page gets what was left of the deadline once the version was known.
      const callMs = yield* leftOf(startMs, totalMs);
      if (spoken.kind === "none") {
        const byService = yield* offered.pipe(Effect.orDie);
        if (!byService.has(service)) {
          return yield* new NoProvider({ function_id: contract.id, service });
        }
      }
      const problem = versionProblem(service, spoken);
      if (problem !== undefined) {
        return yield* new ServiceFailed({
          code: problem.code,
          reason: problem.message,
          service,
        });
      }
      const limit = most ?? 1000;
      const counts = { forgotten: 0, read: 0, recorded: 0, updated: 0 };
      let cursor: string | undefined;
      do {
        const page = yield* call(contract, {
          ...(account === undefined ? {} : { account }),
          ...(cursor === undefined ? {} : { cursor }),
          ...(since === undefined ? {} : { since }),
          limit: Math.min(200, limit - counts.read),
        }).pipe(
          // A service sending one of the layer's own codes meant something else. Mapped
          // before the layer adds its own timed_out.
          Effect.mapError((failure) =>
            failure instanceof ServiceFailed ? recoded(failure) : failure
          ),
          // Each page within the call's share of service_timeout_seconds.
          Effect.timeoutOrElse({
            duration: Duration.millis(callMs),
            orElse: () =>
              Effect.fail(
                new ServiceFailed({
                  code: "timed_out",
                  reason: `${service} did not give a page of its history within ${callMs / 1000} seconds; the plays read so far are kept.`,
                  service,
                })
              ),
          }),
          Effect.catchIf(
            (failure): failure is CallFailed => failure._tag === "CallFailed",
            (failed): Effect.Effect<never, NoProvider | ServiceFailed> =>
              failed.code === "function_not_found"
                ? Effect.fail(
                    new NoProvider({ function_id: contract.id, service })
                  )
                : Effect.fail(
                    new ServiceFailed({
                      code: "unavailable",
                      reason: failed.message,
                      service,
                    })
                  )
          )
        );
        for (const play of page.plays) {
          counts.read += 1;
          const recorded = yield* recordPlay({
            // The account the service read through, the default's name included.
            account: account ?? page.account,
            finishedFraction: finished_fraction,
            mergeMinutes: merge_minutes,
            play,
            source: "import",
          });
          if (recorded.forgotten) {
            counts.forgotten += 1;
          } else if (recorded.created) {
            counts.recorded += 1;
          } else if (recorded.change !== "unchanged") {
            counts.updated += 1;
          }
          if (recorded.change !== "unchanged") {
            yield* raise({
              change: recorded.change,
              event: yield* toEvent(recorded.row).pipe(asUnavailable),
            });
          }
        }
        cursor = page.next_cursor ?? undefined;
      } while (cursor !== undefined && counts.read < limit);
      log.set({ watching: { import: counts, service } });
      return counts;
    })
);

export const historyLive = [
  onWatchLive,
  recordLive,
  listHistoryLive,
  getPlayLive,
  correctLive,
  forgetLive,
  describeForgetLive,
  importHistoryLive,
] as const;
