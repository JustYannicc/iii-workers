// The recorder: receives every wide event the engine stores and writes it to the store, and keeps
// the store inside its limits. It takes an event by putting it in memory and answering, so the
// engine never waits on a disk; a fiber writes what waits in batches (intake.ts).
//
// It runs on a connection without telemetry (see thread.ts): a recorder that left a span or a
// wide event for every record it reads would feed itself, and double what the engine keeps.
import {
  Context,
  Effect,
  Layer,
  Logger,
  Option,
  Ref,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { Duration } from "effect";
import {
  call,
  defineFunction,
  implement,
  observe,
  reconnects,
  sayingChanges,
  serve,
  unreadableKeyIn,
  failureKind,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { adminMode } from "./admin-record.ts";
import { openForWriting } from "./db.ts";
import { makeIntake, say as sayPlainly } from "./intake.ts";
import type { Counts, RecorderSettings } from "./intake.ts";
import { WIDE_EVENT_MARK } from "./record.ts";
import { makeWriter } from "./writer.ts";

export interface RecorderOptions {
  /** The store's file. */
  readonly file: string;
  /**
   * The worker's package name: the observer's id on the engine (stable, so a restart takes the
   * same observer over).
   */
  readonly name: string;
  /**
   * The name the worker's own events carry as `iii.worker`, which are not stored: the name the
   * engine knows the worker by (its container's under Compose, else `name`).
   */
  readonly own: string;
  /** The current settings, read each time they matter. */
  readonly settings: () => RecorderSettings;
  readonly now?: () => number;
}

export class Recorder extends Context.Service<
  Recorder,
  {
    readonly counts: Effect.Effect<Counts>;
    /** Write everything that waits, now. */
    readonly flush: Effect.Effect<void>;
    /** Remove what the limits no longer allow, now. */
    readonly prune: Effect.Effect<void>;
  }
>()("events/Recorder") {}

// How long the writer rests when nothing waits, and how often the limits are checked.
const FLUSH_EVERY = "200 millis";
const PRUNE_EVERY = "5 seconds";
// How often the engine is asked what it dropped for the observer.
const DROPS_EVERY = "20 seconds";
// How many of the engine's records are read and stored between two looks at what arrived.
const CATCH_UP_PART = 250;
// The engine's store holds 1000 records unless its `logs_max_count` was raised.
const CATCH_UP_LIMIT = 20_000;

/** The function the observer calls with each record. */
export const onLog = (id: string) =>
  defineFunction({
    description:
      "Receives each wide event the engine stores, from the observer the recorder keeps on observability::on-log. Not for agents.",
    id,
    input: Schema.Struct({ input: Schema.optional(Schema.Unknown) }),
    // An observer's target: default listings leave it out.
    internal: true,
    // Each record is checked here, and one whose keys cannot be read reliably is skipped.
    keyGuard: "caller",
    output: Schema.Struct({}),
  });

const logsList = defineFunction({
  description: "The engine's newest log records.",
  id: "engine::logs::list",
  input: Schema.Struct({ limit: Schema.Int }),
  // Each record is checked by the recorder, which skips one whose keys cannot be read reliably
  // rather than lose the whole catch-up to it.
  keyGuard: "caller",
  output: Schema.Struct({ logs: Schema.Array(Schema.Json) }),
});

const observerGet = defineFunction({
  description: "One observer, with what the engine dropped for it.",
  id: "engine::observers::get",
  input: Schema.Struct({ id: Schema.String }),
  // The answer holds the observer's filters, keyed as this worker wrote them (one with a
  // backslash); only what is read here is checked.
  keyGuard: "read",
  output: Schema.Struct({
    dropped: Schema.optional(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
    ),
  }),
});

const numbersOf = (record: Record<string, unknown>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number"
    )
  );

const say = (message: string) =>
  Effect.sync(() => {
    sayPlainly(message);
  });

/** Effect's log lines said the same way: on this connection, without telemetry, they go nowhere. */
const plainLog = Logger.layer([
  Logger.make(({ message }) => {
    sayPlainly(String(message));
  }),
]);

/**
 * `work` with anything unexpected said on stderr and survived: a forked fiber that dies is
 * otherwise silent, and the recorder would look alive while one of its loops is gone.
 */
const reported =
  (what: string) =>
  <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
    work.pipe(
      Effect.asVoid,
      // Said, then a pause: a loop that fails every time must not spin.
      Effect.catchCause((cause) =>
        say(`${what}: ${failureKind(cause)}`).pipe(
          Effect.andThen(Effect.sleep("1 second"))
        )
      )
    );

/**
 * Run `step` for ever: again at once while it says more is left (other fibers are let in
 * between), after `rest` when it says nothing is.
 */
const whileMore = (step: () => boolean, rest: Duration.Input, what: string) =>
  Effect.sync(step).pipe(
    Effect.flatMap((more) => (more ? Effect.yieldNow : Effect.sleep(rest))),
    reported(what),
    Effect.forever
  );

/** Run `step` until it says nothing is left. */
const until = (step: () => boolean) =>
  Effect.sync(step).pipe(
    Effect.repeat({ while: (more) => more }),
    Effect.asVoid
  );

/**
 * The recorder as a layer: opens the store, offers the observer's target, observes
 * `observability::on-log` for wide events, and writes, removes and catches up for as long as it
 * lives. Closing it writes what still waits.
 */
export const recorder = (
  options: RecorderOptions
): Layer.Layer<Recorder, never, IIIWorker> =>
  Layer.effect(
    Recorder,
    Effect.gen(function* recorderLayer() {
      const adminKey = adminMode(process.env);
      const writer = yield* Effect.acquireRelease(
        Effect.sync(() => makeWriter(openForWriting(options.file))),
        (open) =>
          Effect.sync(() => {
            open.close();
          })
      );
      const intake = makeIntake(writer, {
        adminKey,
        now: options.now ?? Date.now,
        own: options.own,
        settings: options.settings,
      });

      // What still waits is written when the recorder closes, before the store does.
      yield* Effect.addFinalizer(() => until(intake.flush));

      yield* Effect.forkScoped(
        whileMore(intake.flush, FLUSH_EVERY, "writing events failed")
      );
      yield* Effect.forkScoped(
        whileMore(intake.prune, PRUNE_EVERY, "removing old events failed")
      );

      // A record whose keys this runtime cannot read reliably is skipped, said the first time.
      let saidSkipping = false;
      const readable = (record: typeof Schema.Json.Type): boolean => {
        if (Option.isNone(unreadableKeyIn(record))) {
          return true;
        }
        if (!saidSkipping) {
          saidSkipping = true;
          sayPlainly(
            "skipped a record whose keys this runtime cannot read reliably (iii-effect's key self-test); others like it are skipped without a word"
          );
        }
        return false;
      };

      const target = onLog(`${options.name}::on-log`);
      yield* Layer.build(
        serve(
          implement(target, ({ input }) =>
            Effect.sync(() => {
              const asJson = Schema.decodeUnknownOption(Schema.Json)(input);
              if (Option.isNone(asJson) || readable(asJson.value)) {
                intake.accept(input);
              }
              return {};
            })
          )
        )
      );

      // One catch-up at a time: a reconnect during one waits for it.
      const oneAtATime = yield* Semaphore.make(1);

      /** Events the engine still holds that did not arrive live: read, and stored if new. */
      const catchUp = Effect.gen(function* catchingUp() {
        if (!options.settings().catchUp || !options.settings().record) {
          return;
        }
        const { logs } = yield* call(
          logsList,
          { limit: CATCH_UP_LIMIT },
          { timeout: "20 seconds" }
        );
        // A part at a time, so records arriving meanwhile are taken in between.
        for (let at = 0; at < logs.length; at += CATCH_UP_PART) {
          intake.catchUp(logs.slice(at, at + CATCH_UP_PART).filter(readable));
          yield* Effect.yieldNow;
        }
      }).pipe(
        Semaphore.withPermits(oneAtATime, 1),
        Effect.catchTag("CallFailed", (failed) =>
          say(`could not read the engine's recent logs: ${failed.message}`)
        )
      );

      yield* Effect.forkScoped(
        Effect.gen(function* observing() {
          yield* observe(
            {
              capture: ["input"],
              // Only wide events are delivered: the engine checks the mark, not the worker.
              filters: {
                [`input.attributes.${WIDE_EVENT_MARK.replaceAll(".", String.raw`\.`)}`]:
                  { $eq: true },
              },
              function_id: "observability::on-log",
            },
            target,
            { id: options.name }
          ).pipe(
            sayingChanges("observing the engine's logs"),
            Effect.retry(Schedule.spaced("2 seconds")),
            Effect.provide(plainLog)
          );
          intake.setObserving();
          yield* catchUp;
        }).pipe(reported("observing the engine's logs failed"))
      );
      // After a reconnect the SDK observes again by itself; what the engine stored meanwhile is
      // read once the observer has had time to come back. Listening from the start, so a
      // reconnect during the first catch-up is not missed.
      yield* Effect.forkScoped(
        reconnects.pipe(
          Stream.runForEach(() =>
            Effect.sleep("2 seconds").pipe(Effect.andThen(catchUp))
          ),
          reported("catching up after a reconnect failed")
        )
      );

      // What the engine itself did not deliver (its queues were full, the worker was away). When
      // that grows, the newest of what was missed may still be in the engine's recent logs.
      // A failure is said once, and again only when it changes, so a loop that fails every time
      // is seen without filling the log.
      const lastFailure = yield* Ref.make("");
      yield* Effect.forkScoped(
        call(observerGet, { id: options.name }, { timeout: "10 seconds" }).pipe(
          Effect.tap(() => Ref.set(lastFailure, "")),
          Effect.flatMap(({ dropped }) =>
            intake.setEngineDropped(numbersOf(dropped ?? {}))
              ? catchUp
              : Effect.void
          ),
          Effect.catchTag("CallFailed", (failed) =>
            Ref.getAndSet(lastFailure, failed.message).pipe(
              Effect.flatMap((said) =>
                said === failed.message
                  ? Effect.void
                  : say(
                      `could not read what the engine dropped: ${failed.message}`
                    )
              )
            )
          ),
          reported("reading what the engine dropped failed"),
          Effect.andThen(Effect.sleep(DROPS_EVERY)),
          Effect.forever
        )
      );

      return {
        counts: Effect.sync(intake.counts),
        flush: until(intake.flush),
        prune: until(intake.prune),
      };
    })
  );
