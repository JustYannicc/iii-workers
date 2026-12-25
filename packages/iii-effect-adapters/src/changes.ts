/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A service's changes as an iii event, the way iii's stock workers offer theirs: a private
// `<worker>::on-<thing>` function that only its worker calls and anyone observes. Behind it, for a
// service whose webhooks cannot reach the engine, a poll: one upstream call per tick, from a
// cursor kept in iii's `state`, and only while something observes the event.
import type { Result } from "effect";
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Queue,
  Schema,
  Semaphore,
} from "effect";
import {
  CallFailed,
  call,
  defineFunction,
  EvlogLogger,
  implement,
  isObserved,
  serve,
  sayOnChange,
  failureName,
} from "iii-effect";

import {
  clearRecords,
  dropLockWithoutRecords,
  keptUnder,
  lockScopeOf,
} from "./changes-forget.ts";
import { lookOf } from "./changes-look.ts";
import { PollFailed, PollOutput, pollId } from "./changes-shapes.ts";
import type {
  Change,
  ChangesOptions,
  KeyLook,
  LookOutput,
  SkipReason,
} from "./changes-shapes.ts";
import { recordKeyOf } from "./changes-store.ts";
import { withLock } from "./lock.ts";

export {
  PollFailed,
  PollOutput,
  pollId,
  ProblemCode,
  refusedPoll,
  RestartReason,
} from "./changes-shapes.ts";
export type { Change, ChangesOptions, Poll } from "./changes-shapes.ts";

const MIN_EVERY = Duration.seconds(10);
const MAX_BACKOFF = Duration.minutes(30);
// The longest wait a service is taken at its word for: an odd Retry-After would silence an account
// for years. After it the service is asked once, and may say so again.
const LONGEST_ASKED = Duration.days(1);
const MORE_AFTER = Duration.seconds(1);
const ATTEMPTS = 5;
const atLeastOne = (n: number) => Math.max(1, Math.floor(n));

const DUE_LIMIT = 1000;
const RAISES_PER_LOOK = 25;
// A call in flight when the engine restarts is never answered: a look longer than this has lost
// one, gives up, and lets the next tick look. A setting per use (`lookLimit`), this unless given.
const LOOK_LIMIT: Duration.Input = "2 minutes";
const LEASE_MARGIN = Duration.seconds(30);

// Why the clock leaves out one of several keys.
const WAITING = "waiting after a refusal";
const LATER = "its turn is later";
const POLLING = "already polling";
const LEFT_OUT: ReadonlySet<string> = new Set([LATER, WAITING]);

/** How long to wait after `failures` refusals in a row: doubling, never sooner than asked, up to a day. */
const waitAfter = (
  every: Duration.Duration,
  failures: number,
  { retry_after_ms }: PollFailed
) =>
  Duration.max(
    Duration.min(
      Duration.times(every, 2 ** Math.min(failures, 8)),
      MAX_BACKOFF
    ),
    Duration.min(Duration.millis(retry_after_ms ?? 0), LONGEST_ASKED)
  );

/**
 * Serves `event`, and a poll behind it: `<event>::poll`, internal, one invocation (with its wide
 * event) per tick, which a person can also call to poll now.
 *
 * What a subscriber may rely on is the README's "Changes": at least once while observed, an
 * `event_id` that depends only on the change, a starting point and then only what was raised,
 * nothing lost silently, and raising again bounded by `attempts`.
 *
 * `kept` says whose the records are and deletes one account's, for a worker whose poll gives the
 * `owner` of its cursor.
 */
export const changes = <C extends Change, R = never, RE = never>(
  options: ChangesOptions<C, R, RE>
) => {
  const { event } = options;
  const events = [event, ...(options.also ?? [])];
  const route = options.route ?? (() => event);
  const scope = options.slot?.scope ?? "changes";
  const key = options.slot?.key ?? event.id;
  const attemptsOf = (options.attempts ?? Effect.succeed(ATTEMPTS)).pipe(
    Effect.map(atLeastOne)
  );
  const dueLimitOf = (options.dueLimit ?? Effect.succeed(DUE_LIMIT)).pipe(
    Effect.map(atLeastOne)
  );
  const raisesPerLookOf = (
    options.raisesPerLook ?? Effect.succeed(RAISES_PER_LOOK)
  ).pipe(Effect.map(atLeastOne));
  const lookLimitOf = (options.lookLimit ?? Effect.succeed(LOOK_LIMIT)).pipe(
    Effect.map(Duration.fromInputUnsafe)
  );
  const whileObserved = options.whileObserved !== false;
  // How each running copy of the layer starts a key afresh: `kept` is used from outside of it.
  const afresh = new Set<(at: string) => Effect.Effect<void>>();
  const spec = defineFunction({
    description: `Polls for what ${event.id} reports and calls it once per change. Runs by itself while something observes ${event.id}; call it to poll now.`,
    error: PollFailed,
    id: pollId(event.id),
    input: Schema.Struct({
      due_only: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Leave out the accounts still waiting after a refusal, and while one has more to read those whose own time has not come, as the worker's own clock does. Without it every account is asked now.",
        })
      ),
    }),
    internal: true,
    // It asks the service and raises the worker's own event: in nobody's name.
    onBehalf: "nobody_else",
    output: PollOutput,
  });
  // Clears a key's records, so its next look starts from now. A person's step, after a record could
  // not be read: it writes, and agents are denied it (`*::poll::*`).
  const reset = defineFunction({
    // State not answering: nothing may have been cleared; call again.
    error: CallFailed,
    description: `Clears the records behind ${event.id} for one key ("" unless given), so its next look starts again from now. For a record that could not be read (record_unreadable); what was due and not raised is not raised.`,
    guard: { facts: () => ({ effect: "write" }) },
    id: `${pollId(event.id)}::reset`,
    input: Schema.Struct({ key: Schema.optionalKey(Schema.String) }),
    internal: true,
    onBehalf: "nobody_else",
    output: Schema.Struct({ cleared: Schema.Array(Schema.String) }),
    readOnly: false,
  });

  const layer = Layer.unwrap(
    Effect.gen(function* changesLayer() {
      const polling = yield* Semaphore.make(1);
      // Polled while any of the events is observed, unless the worker looks regardless.
      const anyObserved = Effect.all(events.map((one) => isObserved(one))).pipe(
        Effect.map((observed) => observed.includes(true))
      );
      const due = whileObserved ? anyObserved : Effect.succeed(true);
      // The keys whose last look failed, and when each may be asked again. In memory: a restart
      // asks once more. With `keys` this alone keeps a refused key from being asked too soon: the
      // clock goes on ticking for the others. Only the clock honours it: a poll made by hand asks
      // every key now.
      const refusals = new Map<
        string,
        { readonly failures: number; readonly until: number }
      >();
      // When the clock last looked at each key, and whether it had more to read. While one has, the
      // clock looks a second apart, and only at that one and at those whose own time has come: were
      // all looked at each time, two accounts with much to read would keep each other going, and a
      // quiet one would be asked for every second.
      const turns = new Map<
        string,
        { readonly ended: number; readonly more: boolean }
      >();
      const isItsTurn = (at: string, now: number, every: Duration.Duration) => {
        const last = turns.get(at);
        const isReadingOn = [...turns.values()].some(({ more }) => more);
        // A clock that was set back says nothing of how long ago it was.
        return (
          !isReadingOn ||
          last === undefined ||
          last.more ||
          now < last.ended ||
          now - last.ended >= Duration.toMillis(every)
        );
      };
      // The keys started afresh since the clock's last tick began: what that tick saw of them is
      // over, and the next one looks at them.
      const restartedKeys = new Set<string>();
      // Wakes the clock from its wait: a reset, or a removed account whose wait it was, asks for a
      // look now, however long it had to wait.
      const wake = yield* Queue.sliding<true>(1);
      const startAfresh = (at: string) =>
        Effect.suspend(() => {
          refusals.delete(at);
          turns.delete(at);
          restartedKeys.add(at);
          return Effect.asVoid(Queue.offer(wake, true));
        });
      yield* Effect.acquireRelease(
        Effect.sync(() => afresh.add(startAfresh)),
        () => Effect.sync(() => afresh.delete(startAfresh))
      );
      const lookAt = lookOf({
        attempts: attemptsOf,
        due,
        dueLimit: dueLimitOf,
        event,
        key,
        // Only an answer of the service ends a key's wait: a look that asked nothing (nobody
        // observes, another copy looks) leaves it.
        poll: (cursor, at) =>
          options
            .poll(cursor, at)
            .pipe(Effect.tap(() => Effect.sync(() => refusals.delete(at)))),
        raisesPerLook: raisesPerLookOf,
        route,
        scope,
      });

      // One look at a time across copies of the worker (a restart that overlaps), per key: it saves
      // doing the work twice. The bound is the count in the due list, claimed before each raise. A
      // look ends within its limit, inside the lease. A copy that finds another looking skips.
      const lockOf = (at: string, limit: Duration.Duration) =>
        withLock(recordKeyOf(key, at), {
          lease: Duration.sum(limit, LEASE_MARGIN),
          scope: lockScopeOf(scope),
          timeout: "0 millis",
        });

      const skipWith = (skipped: typeof SkipReason.Type) =>
        Effect.gen(function* skip() {
          (yield* EvlogLogger).set({ changes: { event: event.id, skipped } });
          return { emitted: 0, more: false, skipped } satisfies LookOutput;
        });

      // One key's look, bounded in time, under its lock.
      const guarded = (at: string) =>
        lookLimitOf
          .pipe(
            Effect.flatMap((limit) =>
              lookAt(at).pipe(
                Effect.timeoutOrElse({
                  duration: limit,
                  orElse: () =>
                    Effect.fail(
                      new PollFailed({
                        reason: `no answer within ${Duration.format(limit)}: a call was lost, as in an engine restart`,
                      })
                    ),
                }),
                lockOf(at, limit)
              )
            )
          )
          .pipe(
            Effect.catchTag("LockTimeout", () =>
              skipWith("another copy is looking")
            ),
            Effect.catchTag("CallFailed", (failure) =>
              Effect.fail(
                new PollFailed({
                  reason: `state did not answer: ${failure.message}`,
                })
              )
            ),
            Effect.tapError(() =>
              dropLockWithoutRecords(scope, recordKeyOf(key, at))
            )
          );

      const interval = options.every.pipe(
        Effect.map((every) =>
          Duration.max(Duration.fromInputUnsafe(every), MIN_EVERY)
        )
      );

      const lookUnlessWaiting = (at: string, dueOnly: boolean) =>
        Effect.gen(function* lookOrWait() {
          const before = refusals.get(at);
          if (
            dueOnly &&
            before !== undefined &&
            (yield* Clock.currentTimeMillis) < before.until
          ) {
            return {
              emitted: 0,
              more: false,
              skipped: WAITING,
            } satisfies LookOutput;
          }
          if (
            dueOnly &&
            !isItsTurn(at, yield* Clock.currentTimeMillis, yield* interval)
          ) {
            return {
              emitted: 0,
              more: false,
              skipped: LATER,
            } satisfies LookOutput;
          }
          return yield* guarded(at).pipe(
            Effect.tapError((failure) =>
              Effect.gen(function* holdKey() {
                const last = refusals.get(at);
                const failures = (last?.failures ?? 0) + 1;
                const wait = waitAfter(yield* interval, failures, failure);
                const now = yield* Clock.currentTimeMillis;
                refusals.set(at, {
                  failures,
                  // A poll by hand that fails never shortens what the service asked before.
                  until: Math.max(
                    last?.until ?? 0,
                    now + Duration.toMillis(wait)
                  ),
                });
              })
            )
          );
        });

      // What the clock's tick means for each key's next one. All from the end of the tick, so keys
      // looked at together stay together.
      const noteTurns = (
        keys: readonly string[],
        looks: readonly Result.Result<KeyLook, PollFailed>[]
      ) =>
        Effect.gen(function* note() {
          const ended = yield* Clock.currentTimeMillis;
          for (const at of turns.keys()) {
            if (!keys.includes(at)) {
              turns.delete(at);
            }
          }
          for (const [index, at] of keys.entries()) {
            const look = looks[index];
            const one = look?._tag === "Success" ? look.success : undefined;
            const isLeftOut =
              one?.skipped !== undefined && LEFT_OUT.has(one.skipped);
            // One that was left out keeps the time it was last looked at.
            if (!isLeftOut && !restartedKeys.has(at)) {
              turns.set(at, { ended, more: one?.more === true });
            }
          }
        });

      /** How long until some key's turn: `every`, or less for one last looked at while another read on. */
      const untilNextTurn = (every: Duration.Duration) =>
        Effect.gen(function* soonest() {
          const now = yield* Clock.currentTimeMillis;
          let wait = Duration.toMillis(every);
          for (const [at, { ended }] of turns) {
            // One that was refused is looked at in the tick after its wait, also when the wait ended
            // during this tick: a tick of its own would look at the others early.
            if (!refusals.has(at)) {
              wait = Math.min(wait, ended + Duration.toMillis(every) - now);
            }
          }
          return Duration.max(Duration.millis(wait), MORE_AFTER);
        });

      // Every key's look, one after the other; one key failing does not hold the others, and the
      // poll fails only when every key failed.
      const lookAtEach = (keys: readonly string[], dueOnly: boolean) =>
        Effect.gen(function* everyKey() {
          const looks = yield* Effect.all(
            keys.map((at) =>
              lookUnlessWaiting(at, dueOnly).pipe(
                Effect.map((one): KeyLook => ({ ...one, key: at })),
                Effect.result
              )
            )
          );
          if (dueOnly) {
            yield* noteTurns(keys, looks);
          }
          const failures = looks.flatMap((one) =>
            one._tag === "Failure" ? [one.failure] : []
          );
          const [first] = failures;
          if (first !== undefined && failures.length === looks.length) {
            return yield* Effect.fail(
              new PollFailed({
                reason: failures.map((failure) => failure.reason).join("; "),
                // For who polled by hand: the soonest any key may be asked again.
                retry_after_ms: Math.min(
                  ...failures.map((failure) => failure.retry_after_ms ?? 0)
                ),
              })
            );
          }
          const each = looks.map((one, index): KeyLook =>
            one._tag === "Success"
              ? one.success
              : {
                  emitted: 0,
                  failed: one.failure.reason,
                  key: keys[index] ?? "",
                  more: false,
                }
          );
          const codes = [...new Set(each.flatMap((one) => one.codes ?? []))];
          const gaveUp = each.flatMap((one) => one.gave_up ?? []);
          const summed: PollOutput = {
            emitted: each.reduce((sum, one) => sum + one.emitted, 0),
            looks: each,
            more: each.some((one) => one.more),
          };
          const coded = codes.length === 0 ? summed : { ...summed, codes };
          const said =
            gaveUp.length === 0 ? coded : { ...coded, gave_up: gaveUp };
          (yield* EvlogLogger).set({ changes: { ...said } });
          return said;
        });

      const keysOf = options.keys;
      const lookAll = (dueOnly: boolean) =>
        keysOf === undefined
          ? guarded("")
          : keysOf.pipe(Effect.flatMap((keys) => lookAtEach(keys, dueOnly)));

      const tick = Effect.suspend(() => {
        restartedKeys.clear();
        return lookAll(true);
      });
      // A key started afresh while a poll ran that is not the clock's woke it in vain: it is woken
      // again. Only a poll that ran does, or a tick that finds one running would wake the next.
      const wakeForRestarted = Effect.suspend(() =>
        restartedKeys.size === 0
          ? Effect.void
          : Effect.asVoid(Queue.offer(wake, true))
      );

      // One poll at a time in this process: a call by hand while the clock's poll runs is skipped.
      const handler = ({ due_only }: { readonly due_only?: boolean }) =>
        Effect.gen(function* pollUnlessPolling() {
          const ran = yield* Semaphore.withPermitsIfAvailable(
            polling,
            1
          )(due_only === true ? tick : lookAll(false)).pipe(
            Effect.onExit((exit) =>
              exit._tag === "Success" && exit.value._tag === "None"
                ? Effect.void
                : wakeForRestarted
            )
          );
          if (ran._tag === "Some") {
            return ran.value;
          }
          return yield* skipWith(POLLING);
        });

      // The clock: waits a tick, polls when observed, waits longer after a refusal. It starts with
      // the shortest wait, so a worker that restarts does not poll the moment it is back, nor
      // waits a whole interval read before its settings have loaded.
      const loop = Effect.gen(function* loop() {
        let failures = 0;
        let wait = MIN_EVERY;
        for (;;) {
          const woken = yield* Effect.raceFirst(
            Effect.as(Effect.sleep(wait), false),
            Queue.take(wake)
          );
          if (woken) {
            failures = 0;
          }
          const every = yield* interval;
          wait = every;
          if (!(yield* due)) {
            failures = 0;
            continue;
          }
          // A tick looks at every key in turn, each within the look limit.
          const looks =
            options.keys === undefined ? 1 : (yield* options.keys).length;
          const limit = Duration.times(yield* lookLimitOf, Math.max(1, looks));
          // Through the engine, so each tick is an invocation with its wide event and trace.
          const result = yield* call(
            spec,
            { due_only: true },
            { dispatch: "remote", timeout: Duration.sum(limit, LEASE_MARGIN) }
          ).pipe(Effect.result);
          if (result._tag === "Success") {
            failures = 0;
            yield* sayOnChange(`${event.id}: a poll`, undefined);
            // A poll by hand is running: it asks every key, so none is due before the next tick.
            if (result.success.skipped === POLLING) {
              continue;
            }
            // The service has more right now: read on, a second apart.
            wait = result.success.more
              ? MORE_AFTER
              : yield* untilNextTurn(every);
            continue;
          }
          const error = result.failure;
          if (error._tag === "PollFailed") {
            // The service said no: back off, doubling, never sooner than it asked.
            failures += 1;
            // With keys, each waits by itself and the clock goes on ticking: an account connected
            // meanwhile, or asked again by hand, is not held up by the others.
            wait =
              options.keys === undefined
                ? waitAfter(every, failures, error)
                : every;
          }
          // Otherwise the call itself failed (the engine away, an answer refused): said once
          // while it repeats, then tried again at the next tick.
          if (error._tag !== "PollFailed") {
            yield* sayOnChange(`${event.id}: a poll`, failureName(error));
          }
        }
      });

      // A defect (a setting that cannot be read) must not stop the clock for good.
      const clock = loop.pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`${event.id}: the poll clock stopped`, cause)
        ),
        Effect.andThen(Effect.sleep(MIN_EVERY)),
        Effect.forever
      );

      return Layer.effectDiscard(Effect.forkScoped(clock)).pipe(
        Layer.provideMerge(
          serve(
            implement(spec, handler),
            implement(reset, ({ key: at }) =>
              Effect.gen(function* clear() {
                const cleared = yield* clearRecords(
                  scope,
                  recordKeyOf(key, at ?? "")
                );
                // A person asked for a fresh start: the key is looked at now.
                yield* startAfresh(at ?? "");
                (yield* EvlogLogger).set({ changes: { cleared } });
                return { cleared };
              })
            ),
            ...events.map((one) =>
              implement(one, (change) =>
                Effect.gen(function* emit() {
                  (yield* EvlogLogger).set({ changes: { event: one.id } });
                  return change;
                })
              )
            )
          )
        )
      );
    })
  );
  const kept = keptUnder(scope, key, (at) =>
    Effect.forEach([...afresh], (start) => start(at), { discard: true })
  );
  return { kept, layer, reset, spec };
};
