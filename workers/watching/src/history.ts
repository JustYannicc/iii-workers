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
import { incompleteProblems } from "./fan-out.ts";
import type { Source } from "./fan-out.ts";
import { forgetting } from "./history.contracts.ts";
import { providerContracts } from "./provider.ts";
import type { ProviderContracts } from "./provider.ts";
import { recordPlay } from "./record.ts";
import { settings } from "./settings.ts";
import { ServiceFailed } from "./shapes.ts";
import type { Problem } from "./shapes.ts";
import {
  correctPlay,
  forgetPlay,
  listPlays,
  shownById,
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
        Effect.catchTag("CallFailed", ({ code }) =>
          Effect.gen(function* notRaised() {
            (yield* EvlogLogger).set({ not_raised: { [onWatch.id]: code } });
            yield* Effect.logWarning(`${onWatch.id} was not raised (${code})`);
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
  shownById(id).pipe(
    Effect.flatMap((row) =>
      row === undefined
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

/** What a service could not give of its history, gathered over the pages of one import. */
const gapsOf = (source: Source) => {
  // By what they say: a part that cannot be read is missing from every page.
  const parts = new Map<string, Problem>();
  let skipped = 0;
  return {
    add: (
      page: Pick<
        ProviderContracts["history"]["output"]["Type"],
        "incomplete" | "skipped"
      >
    ) => {
      for (const part of incompleteProblems(source, page.incomplete)) {
        parts.set(part.message, part);
      }
      skipped += page.skipped ?? 0;
    },
    said: (): Problem[] =>
      skipped === 0
        ? [...parts.values()]
        : [
            ...parts.values(),
            {
              ...source,
              code: "skipped",
              message: `${source.service} gives too little to keep these plays, such as no time, so they were left out: ${skipped}`,
            },
          ],
  };
};

/**
 * Where one import goes on, the place it was given included: a service that names a place twice
 * would have it read forever. Places of earlier calls are not known here.
 */
const placesOf = (service: string, from: string | undefined) => {
  const given = new Set<string | null>([from ?? null]);
  return (next: string | null) => {
    if (next !== null && given.has(next)) {
      return Effect.fail(
        new ServiceFailed({
          code: "unexpected",
          reason: `${service} gave a place to read on from twice, so what is left cannot be read; the plays read so far are kept.`,
          service,
        })
      );
    }
    given.add(next);
    return Effect.succeed(next ?? undefined);
  };
};

export const importHistoryLive = implement(
  importHistory,
  ({ account, cursor: from, most, service, since }) =>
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
      const gaps = gapsOf(
        account === undefined ? { service } : { account, service }
      );
      const goingOn = placesOf(service, from);
      let cursor = from;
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
        gaps.add(page);
        cursor = yield* goingOn(page.next_cursor);
      } while (cursor !== undefined && counts.read < limit);
      const problems = gaps.said();
      log.set({
        watching: {
          import: counts,
          more: cursor !== undefined,
          problems: problems.map(({ code }) => code),
          service,
        },
      });
      return { ...counts, next_cursor: cursor ?? null, problems };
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
