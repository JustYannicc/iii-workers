// The worker connection: the SDK client, tracing and wide events, as one scoped Layer, and the
// watch that tells the worker when the engine refused it or the connection came back.
import {
  Config,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Stream,
} from "effect";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { registerWorker } from "iii-sdk";

import { engineDrain } from "./event-record.ts";
import { fromClient, stoppedOf } from "./sdk-client.ts";
import type { SdkClient } from "./sdk-client.ts";
import { IIIWorker, OnWorkerStopped } from "./service.ts";
import { tracerLayer } from "./tracer.ts";

// The SDK reports neither a refusal nor a reconnect as an event, so the connection asks. A lost
// connection waits at least 0.7 s before the SDK tries again, so this sees every reconnect.
const WATCH_INTERVAL = Duration.millis(250);
// Leaving the engine flushes the last wide events; past this the process goes without them.
const LEAVE_TIMEOUT = Duration.seconds(3);
/** The default `shutdownGrace`: with the 1 s interrupt wait and leaving, under Docker's 10 s. */
export const DEFAULT_SHUTDOWN_GRACE = Duration.seconds(5);

/**
 * Watch `client`: tell `OnWorkerStopped` once the engine refused the worker, and publish to
 * `reconnected` each time the connection is back after it was lost.
 */
export const watchConnection = (
  client: SdkClient,
  reconnected?: PubSub.PubSub<undefined>
) =>
  Effect.gen(function* watch() {
    // "never" until the first connection, then "up" or "lost".
    let link: "never" | "up" | "lost" = "never";
    while (true) {
      const stopped = stoppedOf(client);
      if (stopped !== undefined) {
        yield* Effect.logError(
          `worker stopped (${stopped.code}): ${stopped.message}`
        );
        (yield* OnWorkerStopped)(stopped);
        return;
      }
      if (client.getConnectionState() === "connected") {
        if (link === "lost" && reconnected !== undefined) {
          yield* PubSub.publish(reconnected, undefined);
        }
        link = "up";
      } else if (link === "up") {
        link = "lost";
      }
      yield* Effect.sleep(WATCH_INTERVAL);
    }
  });

export interface WorkerOptions {
  /** Registry name of the worker, such as `signalbox-hello`: the package name. */
  readonly name: string;
  /** The worker's version, its package version: `service.version` on its spans and logs. */
  readonly version: string;
  readonly description: string;
  /** Engine address; defaults to `III_URL`, then the local engine. */
  readonly url?: string;
  /**
   * How long running invocations may finish at shutdown before they are interrupted. Default 5
   * seconds; keep it 5 seconds under the supervisor's stop timeout (README, Shutdown).
   */
  readonly shutdownGrace?: Duration.Input;
}

const connection = (options: WorkerOptions) =>
  Layer.effect(
    IIIWorker,
    Effect.gen(function* connect() {
      const env = yield* Config.all({
        serviceName: Config.option(Config.String("OTEL_SERVICE_NAME")),
        url: Config.option(Config.String("III_URL")),
      }).pipe(Effect.orDie);
      const client = yield* Effect.acquireRelease(
        Effect.sync(() =>
          registerWorker(options.url ?? Option.getOrUndefined(env.url), {
            // Spans and logs carry the worker's name, unless OTEL_SERVICE_NAME says otherwise.
            otel: {
              serviceName: Option.getOrElse(
                env.serviceName,
                () => options.name
              ),
              serviceVersion: options.version,
            },
            workerDescription: options.description,
            workerName: options.name,
          })
        ),
        (sdk) =>
          Effect.promise(async () => {
            await sdk.shutdown();
          }).pipe(Effect.timeoutOption(LEAVE_TIMEOUT), Effect.asVoid)
      );
      const reconnected = yield* PubSub.unbounded<undefined>();
      yield* Effect.forkScoped(watchConnection(client, reconnected));
      return fromClient(client, {
        name: options.name,
        reconnects: Stream.fromPubSub(reconnected),
        shutdownGrace: Duration.fromInputUnsafe(
          options.shutdownGrace ?? DEFAULT_SHUTDOWN_GRACE
        ),
      });
    })
  );

/**
 * Connect to the engine as `options.name`. Effect spans join the engine's traces, every function
 * invocation is one evlog wide event sent to the engine's logs, and `Effect.log*` lands on it.
 * Closing the layer flushes the events and leaves the engine.
 */
export const layer = (options: WorkerOptions): Layer.Layer<IIIWorker> =>
  Layer.mergeAll(
    tracerLayer,
    initLoggerLayer({
      drain: engineDrain,
      env: { service: options.name, version: options.version },
    }),
    loggerLayer()
  ).pipe(Layer.provideMerge(connection(options)));
