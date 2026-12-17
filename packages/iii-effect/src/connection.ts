import {
  Config,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Stream,
} from "effect";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { registerWorker } from "iii-sdk";

import { keysGuarded } from "./backslash-keys.ts";
import {
  GateNotices,
  NAMED_WITHIN,
  nameGate,
  NAME_GATE_ACTION,
  nameGateEvents,
  reconnectsOf,
} from "./connection-name.ts";
// The worker connection: the SDK client, tracing and wide events, as one scoped Layer, and the
// watch that tells the worker when the engine refused it or the connection came back.
import { servedConnections } from "./connections.ts";
import type { ConnectionsGiven } from "./connections.ts";
import { engineDrain } from "./event-record.ts";
import type { EngineLogs } from "./event-record.ts";
import { payloadsOffTraces } from "./payloads-off.ts";
import { queryRedaction } from "./query-redaction.ts";
import { callVoid, fromClient, stoppedOf } from "./sdk-client.ts";
import type { SdkClient } from "./sdk-client.ts";
import { IIIWorker, OnWorkerStopped } from "./service.ts";
import { tracerLayer } from "./tracer.ts";

/** How the wide-event drain reaches the engine's logs: the worker's own client. */
class EngineLogClient extends Context.Service<EngineLogClient, EngineLogs>()(
  "iii-effect/EngineLogClient"
) {}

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
  /** Registry name of the worker, such as `greeter`: the package name. */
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
  /**
   * `false` for a worker that must leave no trace of its own: no spans, no wide events and no
   * metrics leave the process, and only failed invocations are printed (to stderr, as JSON
   * lines). For a function that runs
   * once per log record or span the engine stores (an observer of `observability::on-log`),
   * where a span or an event per activation would double what the engine keeps. Default `true`.
   */
  readonly telemetry?: boolean;
  /** With telemetry off, print a fixed notice instead of failure and name-gate details. */
  readonly redactLocalEvents?: boolean;
  /**
   * What the worker needs to be connected, its package.json `connections` (`{ needs: [...] }`),
   * served as `<worker>::connections` for the Connections overview. Checked at start.
   */
  readonly connections?: ConnectionsGiven;
}

const connection = (options: WorkerOptions) =>
  Layer.effectContext(
    Effect.gen(function* connect() {
      const env = yield* Config.all({
        serviceName: Config.option(Config.String("OTEL_SERVICE_NAME")),
        url: Config.option(Config.String("III_URL")),
      }).pipe(Effect.orDie);
      const client = yield* Effect.acquireRelease(
        Effect.sync(() =>
          registerWorker(options.url ?? Option.getOrUndefined(env.url), {
            // Spans carry the worker's name, unless OTEL_SERVICE_NAME says otherwise; wide events always do.
            otel:
              options.telemetry === false
                ? { enabled: false, metricsEnabled: false }
                : {
                    // The helpers' fetch patch records each request's url.full and url.query,
                    // unredacted: a worker that keeps payloads out keeps those out too. Effect's
                    // own client span still records the request, every query value redacted
                    // (query-redaction.ts).
                    fetchInstrumentationEnabled: !payloadsOffTraces(),
                    serviceName: Option.getOrElse(
                      env.serviceName,
                      () => options.name
                    ),
                    serviceVersion: options.version,
                  },
            workerDescription: options.description,
            workerName: options.name,
            ...(options.telemetry === false
              ? { enableMetricsReporting: false }
              : {}),
          })
        ),
        (sdk) =>
          Effect.promise(async () => {
            await sdk.shutdown();
          }).pipe(Effect.timeoutOption(LEAVE_TIMEOUT), Effect.asVoid)
      );
      // The layer is built once the engine knows the worker's name, or after NAMED_WITHIN: an
      // engine that is away never keeps the worker from starting. The gate gives a notice when
      // it gives up on an open connection; one the engine has not taken is noticed here, unless
      // the engine refused the worker outright, which the watch below reports.
      if (keysGuarded()) {
        yield* Effect.logWarning(
          `${options.name}: Node ${process.version} fails iii-effect's key self-test, so a payload whose object key cannot be read reliably on this runtime is refused`
        );
      }
      const named = yield* nameGate(client);
      if (
        !(yield* named.ready(NAMED_WITHIN)) &&
        client.getConnectionState() !== "connected" &&
        client.getFatalError() === undefined
      ) {
        yield* named.notify("unanswered");
      }
      const reconnected = yield* PubSub.unbounded<undefined>();
      // The watch's count stands in only where the SDK keeps no count of its own: the drain and
      // the gate tell a new connection by the same count.
      let watched = 0;
      yield* Effect.forkScoped(
        Stream.runForEach(Stream.fromPubSub(reconnected), () =>
          Effect.sync(() => {
            watched += 1;
          })
        )
      );
      yield* Effect.forkScoped(watchConnection(client, reconnected));
      const worker = fromClient(client, {
        name: options.name,
        named,
        reconnects: Stream.fromPubSub(reconnected),
        shutdownGrace: Duration.fromInputUnsafe(
          options.shutdownGrace ?? DEFAULT_SHUTDOWN_GRACE
        ),
      });
      return Context.make(IIIWorker, worker).pipe(
        Context.add(GateNotices, named.notices),
        Context.add(EngineLogClient, {
          connected: () => client.getConnectionState() === "connected",
          reconnects: reconnectsOf(client, () => watched),
          send: callVoid(client),
        })
      );
    })
  );

/**
 * Without telemetry: Effect's own tracer (it exports nothing), and wide events that stay in the
 * process. A failed invocation is still said somewhere, and so is each time the name gate let
 * calls go without the worker's name: one JSON line each through `write`, on stderr in `layer`.
 */
export const untracedLogging = (
  options: Pick<WorkerOptions, "name" | "version" | "redactLocalEvents">,
  write: (line: string) => void
) =>
  Layer.mergeAll(
    initLoggerLayer({
      drain: ({ event }) => {
        if (event.level === "error" || event.action === NAME_GATE_ACTION) {
          write(
            options.redactLocalEvents === true
              ? JSON.stringify({
                  service: options.name,
                  notice:
                    event.action === NAME_GATE_ACTION
                      ? "name gate"
                      : "invocation failed",
                })
              : JSON.stringify(event)
          );
        }
      },
      env: { service: options.name, version: options.version },
      silent: true,
    }),
    loggerLayer()
  );

const untracedLoggers = (options: WorkerOptions) =>
  untracedLogging(options, (line) => {
    console.error(line);
  }).pipe(Layer.provideMerge(connection(options)));

const untraced = (options: WorkerOptions): Layer.Layer<IIIWorker> =>
  nameGateEvents(options.name).pipe(
    Layer.provideMerge(untracedLoggers(options))
  );

const traced = (options: WorkerOptions) =>
  Layer.mergeAll(
    tracerLayer,
    Layer.unwrap(
      Effect.gen(function* engineLogger() {
        const logs = yield* EngineLogClient;
        return initLoggerLayer({
          drain: engineDrain(logs),
          env: { service: options.name, version: options.version },
        });
      })
    ),
    loggerLayer()
  ).pipe(Layer.provideMerge(connection(options)));

/**
 * Connect to the engine as `options.name`. Effect spans join the engine's traces, every function
 * invocation is one evlog wide event sent to the engine's logs, and `Effect.log*` lands on it.
 * Closing the layer flushes the events and leaves the engine.
 */
export const layer = (options: WorkerOptions): Layer.Layer<IIIWorker> => {
  const worker = Layer.merge(
    options.telemetry === false
      ? untraced(options)
      : nameGateEvents(options.name).pipe(Layer.provideMerge(traced(options))),
    queryRedaction
  );
  return options.connections === undefined
    ? worker
    : servedConnections(options.connections).pipe(
        // A declaration check:worker would refuse: the worker does not start.
        Layer.orDie,
        Layer.provideMerge(worker)
      );
};
