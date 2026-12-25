// The recorder in a thread of its own. Two reasons. It needs a second connection to the engine
// with telemetry off, and the SDK's telemetry is one per thread: on the worker's own connection
// each record the recorder reads would leave a span with the whole record in it. And writing
// never competes with a search for the thread, so a heavy search cannot make the recorder late.
import type { MessagePort } from "node:worker_threads";

import { Cause, Deferred, Effect, Exit, Layer, Stream } from "effect";
import { layer, failureKind } from "iii-effect";

import { isRecord } from "./facts.ts";
import { Recording } from "./handlers.ts";
import { say } from "./intake.ts";
import type { Counts, RecorderSettings } from "./intake.ts";
import { Recorder, recorder } from "./recorder.ts";
import { settings } from "./settings.ts";

const ROLE = "events-recorder";

/** What the thread is started with. */
export interface RecorderData {
  readonly role: typeof ROLE;
  /** The worker's name; the recorder connects as `<name>-recorder`. */
  readonly name: string;
  readonly version: string;
  readonly file: string;
  readonly settings: RecorderSettings;
}

export type ToRecorder =
  | { readonly type: "settings"; readonly value: RecorderSettings }
  | { readonly type: "stop" };

export interface FromRecorder {
  readonly type: "counts";
  readonly value: Counts;
}

/** Whether `data` is what a recorder thread is started with. */
export const isRecorderData = (data: unknown): data is RecorderData =>
  isRecord(data) && data.role === ROLE;

const REPORT_EVERY = "1 second";
// The recorder writes what waits and leaves the engine; past this it is ended.
const STOP_WITHIN = "5 seconds";
const RESTART_FIRST_MS = 1000;
const RESTART_MAX_MS = 30_000;

/**
 * In the thread: run the recorder until the worker says stop, reporting its counts. The thread
 * ends 0 after a stop and 1 when the recorder fails (the store cannot be opened).
 */
export const runRecorderThread = (
  data: RecorderData,
  port: MessagePort
): void => {
  // Under Compose the SDK takes the worker's name from III_WORKER_NAME, which the thread
  // inherits: left alone, the recorder would ask for the worker's own name and be refused.
  // That name is also what the worker's own events carry as `iii.worker` (iii-effect's
  // engineName), so the recorder skips events under it.
  const managed = process.env.III_WORKER_NAME?.trim();
  const own = managed === undefined || managed === "" ? data.name : managed;
  if (managed !== undefined && managed !== "") {
    process.env.III_WORKER_NAME = `${managed}-recorder`;
  }
  let current = data.settings;
  const reporting = Layer.effectDiscard(
    Effect.gen(function* report() {
      const { counts } = yield* Recorder;
      yield* Effect.forkScoped(
        counts.pipe(
          Effect.tap((value) =>
            Effect.sync(() => {
              const message: FromRecorder = { type: "counts", value };
              port.postMessage(message);
            })
          ),
          Effect.andThen(Effect.sleep(REPORT_EVERY)),
          Effect.forever
        )
      );
    })
  );
  const main = reporting.pipe(
    Layer.provide(
      recorder({
        file: data.file,
        name: data.name,
        own,
        settings: () => current,
      })
    ),
    Layer.provide(
      layer({
        description:
          "Stores the engine's wide events for the events worker. Runs inside it.",
        name: `${data.name}-recorder`,
        telemetry: false,
        redactLocalEvents: process.env.EVENTS_MODE === "admin-only",
        version: data.version,
      })
    )
  );
  const fiber = Effect.runFork(Layer.launch(main));
  port.on("message", (message: ToRecorder) => {
    if (message.type === "settings") {
      current = message.value;
    } else {
      fiber.interruptUnsafe(fiber.id);
    }
  });
  fiber.addObserver((exit) => {
    const failed = Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause);
    if (failed) {
      say(`the recorder failed: ${failureKind(exit.cause)}`);
    }
    process.exit(failed ? 1 : 0);
  });
};

const recorderSettings = (value: RecorderSettings): RecorderSettings => ({
  catchUp: value.catchUp,
  maxMegabytes: value.maxMegabytes,
  neverStore: [...value.neverStore],
  record: value.record,
  retentionDays: value.retentionDays,
});

/** The part of a `node:worker_threads` Worker the worker's side uses. */
export interface RecorderThread {
  readonly on: ((
    event: "message",
    listener: (message: FromRecorder) => void
  ) => unknown) &
    ((event: "error", listener: (error: Error) => void) => unknown);
  readonly once: (event: "exit", listener: (code: number) => void) => unknown;
  readonly postMessage: (message: ToRecorder) => void;
  readonly terminate: () => Promise<unknown>;
}

// The rule is about windows: a thread's port takes no target origin.
const send = (thread: RecorderThread, message: ToRecorder) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  thread.postMessage(message);
};

/**
 * In the worker: keep a recorder thread running, hand it every settings change, and hold the
 * counts it reports. A recorder that ends by itself is started again, a little later each time.
 */
export const recorderThread = (
  start: (data: RecorderData) => RecorderThread,
  options: {
    readonly name: string;
    readonly version: string;
    readonly file: string;
    /** How long to wait before the first restart; doubles up to 30 seconds. Default 1 second. */
    readonly restartAfter?: number;
  }
) =>
  Layer.effect(
    Recording,
    Effect.gen(function* threadLayer() {
      let latest: Counts | undefined;
      let running: RecorderThread | undefined;

      /** One life of the thread: from its start to its end, stopped when the scope closes. */
      const life = Effect.gen(function* oneLife() {
        const current = yield* settings.get;
        const exited = yield* Deferred.make<number>();
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const thread = start({
              file: options.file,
              name: options.name,
              role: ROLE,
              settings: recorderSettings(current),
              version: options.version,
            });
            thread.on("message", (message) => {
              latest = message.value;
            });
            // Without a listener an error in the thread would end the whole worker.
            thread.on("error", (error) => {
              say(`the recorder thread failed: ${error.message}`);
            });
            // Listened for from the start, so an exit is never missed by whoever waits later.
            thread.once("exit", (code) => {
              Deferred.doneUnsafe(exited, Effect.succeed(code));
            });
            running = thread;
            return thread;
          }),
          (thread) =>
            Effect.sync(() => {
              running = undefined;
              latest = undefined;
              if (!Deferred.isDoneUnsafe(exited)) {
                send(thread, { type: "stop" });
              }
            }).pipe(
              Effect.andThen(Deferred.await(exited)),
              // A recorder that does not stop in time is ended; one that already has is not touched.
              Effect.timeoutOption(STOP_WITHIN),
              Effect.andThen(
                Effect.promise(async () => {
                  if (!Deferred.isDoneUnsafe(exited)) {
                    await thread.terminate();
                  }
                })
              )
            )
        );
        return yield* Deferred.await(exited);
      }).pipe(Effect.scoped);

      yield* Effect.forkScoped(
        Effect.gen(function* keepRunning() {
          const first = options.restartAfter ?? RESTART_FIRST_MS;
          let wait = first;
          while (true) {
            const began = Date.now();
            // Whatever ends a life, a thread that cannot be started included, the next one is tried.
            const ended = yield* life.pipe(
              Effect.map((code) => `exit ${code}`),
              Effect.catchCause((cause) => Effect.succeed(failureKind(cause)))
            );
            say(
              `the recorder ended (${ended}); starting it again in ${wait} ms`
            );
            yield* Effect.sleep(wait);
            // A recorder that ran for a while earns a quick restart again.
            wait =
              Date.now() - began > RESTART_MAX_MS * 2
                ? first
                : Math.min(wait * 2, RESTART_MAX_MS);
          }
        })
      );
      yield* Effect.forkScoped(
        settings.changes.pipe(
          Stream.runForEach((value) =>
            Effect.sync(() => {
              if (running !== undefined) {
                send(running, {
                  type: "settings",
                  value: recorderSettings(value),
                });
              }
            })
          )
        )
      );
      return {
        counts: Effect.sync(() => latest),
      };
    })
  );
