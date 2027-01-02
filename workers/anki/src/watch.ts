// What happens without anyone calling: every minute the engine's cron runs anki::tick, which keeps
// the sync server running when serve is on, syncs on the schedule (and within a minute after a
// write), and compares what is due with the last check to raise anki::on-due and
// anki::on-deck-finished. A sync that moved something raises anki::on-synced.
//
// After a sync fails the tick waits RETRY before trying again, so a refused sign-in is not sent
// every minute. The last due check lives in state so a restart can still see a new day's cards.
import { Effect, Schema, Semaphore } from "effect";
import { EvlogLogger, implement, raise as raiseEvent } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { Activity, deckKeys } from "./activity.ts";
import { mirror } from "./backups.ts";
import { askBridge, operationOf } from "./bridged.ts";
import { onDeckFinished, onDue } from "./contract/cards.ts";
import type { Failure } from "./contract/failures.ts";
import { onSynced, sync, tick } from "./contract/sync.ts";
import { machine } from "./machine.ts";
import { SyncServer } from "./server.ts";
import type { ServerState } from "./server.ts";
import { settings } from "./settings.ts";

const Watched = Schema.Struct({
  decks: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      learning: Schema.Int,
      name: Schema.String,
      new: Schema.Int,
      review: Schema.Int,
      reviewed_today: Schema.Int,
    })
  ),
  today: Schema.Int,
});
const RETRY_MS = 5 * 60_000;

const total = (deck: (typeof Watched.Type)["decks"][number]) =>
  deck.new + deck.learning + deck.review;

/**
 * Tells observers; a raise that fails is said on the invocation's wide event with the engine's
 * code, and logged, never the caller's failure.
 */
const raise = <A>(spec: FunctionSpec<A, A, never>, event: A) =>
  raiseEvent(spec, event).pipe(
    Effect.asVoid,
    Effect.catchTag("CallFailed", ({ code }) =>
      Effect.gen(function* notRaised() {
        (yield* EvlogLogger).set({ not_raised: { [spec.id]: code } });
        yield* Effect.logWarning(`${spec.id} was not raised (${code})`);
      })
    )
  );

/** Compares what is due with the last check and raises the events. */
const checkOnce = Effect.gen(function* check() {
  const activity = yield* Activity;
  const now = yield* askBridge(Watched, "watch", {});
  yield* activity.stamp("checked");
  const deckKey = deckKeys();
  const keys = now.decks.map((deck) => [deck, deckKey(deck.id)] as const);
  const before = yield* activity.swap({
    decks: Object.fromEntries(
      keys.map(([deck, key]) => [key, total(deck) > 0])
    ),
    today: now.today,
  });
  if (before === undefined) {
    return { baseline: true, due: 0, finished: 0 };
  }
  let raisedDue = 0;
  let raisedFinished = 0;
  for (const [deck, key] of keys) {
    const was = before.decks[key];
    if (was === undefined) {
      continue;
    }
    const left = total(deck);
    if (!was && left > 0) {
      raisedDue += 1;
      yield* raise(onDue, {
        deck: deck.name,
        deck_id: deck.id,
        learning: deck.learning,
        new: deck.new,
        review: deck.review,
        total: left,
      });
    } else if (
      now.today === before.today &&
      was &&
      left === 0 &&
      deck.reviewed_today > 0
    ) {
      raisedFinished += 1;
      yield* raise(onDeckFinished, {
        deck: deck.name,
        deck_id: deck.id,
        reviewed_today: deck.reviewed_today,
      });
    }
  }
  return { baseline: false, due: raisedDue, finished: raisedFinished };
});

// Keep the bridge read and the state exchange in the same order across overlapping checks.
export const check = Semaphore.makeUnsafe(1).withPermits(1)(checkOnce);

const logCheckFailure = (failure: Failure) =>
  Effect.logWarning(`the due check failed: ${failure._tag}`);

/** A check whose failure is logged, never the caller's: the events are a side effect. */
export const checkQuietly = check.pipe(
  Effect.asVoid,
  Effect.catchTags({
    BadInput: logCheckFailure,
    ChangedSince: logCheckFailure,
    DuplicateNote: logCheckFailure,
    FullSyncRequired: logCheckFailure,
    NotFound: logCheckFailure,
    NotOffered: logCheckFailure,
    NotSetUp: logCheckFailure,
    NotSyncedYet: logCheckFailure,
    RuntimeUnavailable: logCheckFailure,
    SyncFailed: logCheckFailure,
    TooLarge: logCheckFailure,
    WouldForceFullSync: logCheckFailure,
  })
);

/** One sync, as anki::sync and the tick run it; raises anki::on-synced when it moved something. */
export const syncNow = (args: { readonly media?: boolean }) =>
  Effect.gen(function* syncNowRun() {
    const activity = yield* Activity;
    const result = yield* askBridge(
      sync.output,
      operationOf(sync.id),
      args
    ).pipe(Effect.tapError(() => activity.stamp("failed")));
    yield* activity.stamp("synced");
    const sent = Object.values(result.sent).reduce(
      (sum, count) => sum + count,
      0
    );
    if (result.received || sent > 0) {
      yield* raise(onSynced, {
        at: result.at,
        full_sync: result.full_sync,
        received: result.received,
        sent,
      });
    }
    return result;
  });

export const syncLive = implement(sync, (input) =>
  syncNow(input).pipe(Effect.tap(() => checkQuietly))
);

const describe = (failure: Failure) => `${failure._tag}: ${failure.message}`;

// One round at a time: a fire that finds the last round still running (a slow first start, a
// long sync) is skipped, instead of the engine queueing fires behind it.
const rounds = Semaphore.makeUnsafe(1);

// Codes and the listening address are fields, so a beyond-loopback server or a held port can be
// found among the wide events without reading their text.
const serverFields = (server: ServerState) => ({
  server: server.running,
  server_code: server.problem?.code ?? null,
  server_leftover_stopped: server.leftover,
  server_listen: server.listen,
  server_listening: server.listening,
  server_problem: server.problem?.text ?? null,
});

const serverReport = (server: ServerState) => ({
  listening: server.listening,
  server: server.problem?.text ?? null,
  server_code: server.problem?.code ?? null,
});

const round = Effect.gen(function* tickRound() {
  const wide = yield* EvlogLogger;
  const current = yield* settings.get;
  const server = yield* (yield* SyncServer).ensure;
  wide.set({ anki: serverFields(server) });
  const reported = serverReport(server);
  if (machine().folder === "") {
    return { checked: false, ...reported, synced: null };
  }
  const activity = yield* Activity;
  const times = yield* activity.times;
  const now = Date.now();
  let synced: string | null = null;
  if (machine().account !== "") {
    const scheduled =
      current.syncEveryMinutes > 0 &&
      now - times.synced >= current.syncEveryMinutes * 60_000;
    const afterWrite = current.syncAfterWrites && times.wrote > times.synced;
    // Only while the last attempt failed: a sync that worked since ends the rest.
    const resting =
      times.failed > times.synced && now - times.failed < RETRY_MS;
    if ((scheduled || afterWrite) && !resting) {
      synced = yield* syncNow({}).pipe(
        Effect.as("ok"),
        Effect.catch((error) => Effect.succeed(describe(error)))
      );
      wide.set({
        anki: {
          sync: synced,
          sync_reason: afterWrite ? "write" : "schedule",
        },
      });
    }
  }
  let checked = false;
  if (
    current.checkEveryMinutes > 0 &&
    (synced === "ok" ||
      now - times.checked >= current.checkEveryMinutes * 60_000)
  ) {
    const outcome = yield* check.pipe(
      Effect.map((counts) => ({ ...counts, failure: null as string | null })),
      Effect.catch((error) =>
        Effect.succeed({
          baseline: false,
          due: 0,
          failure: describe(error),
          finished: 0,
        })
      )
    );
    wide.set({ anki: { check: outcome } });
    checked = outcome.failure === null;
  }
  // Backups Anki wrote since the last round go to the storage bucket.
  const backups = yield* mirror.pipe(
    Effect.map(
      (done) => done.problem ?? `${done.copied} copied, ${done.removed} removed`
    ),
    Effect.catch((error) => Effect.succeed(describe(error)))
  );
  wide.set({ anki: { backups } });
  return { checked, ...reported, synced };
});

export const tickLive = implement(tick, () =>
  rounds
    .withPermitsIfAvailable(1)(round)
    .pipe(
      Effect.map((ran) =>
        ran._tag === "Some"
          ? ran.value
          : {
              checked: false,
              listening: null,
              server: null,
              server_code: null,
              synced: "skipped: the last round is still running",
            }
      )
    )
);
