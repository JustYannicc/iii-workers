// The engine runs a connection's calls as soon as they arrive, but stamps the caller's name from
// the SDK's `engine::workers::register`, which the SDK sends on every socket open and does not
// wait for; a call that arrives first reaches its callee with no name (README, Connecting). The
// gate holds the worker's outbound calls until the engine lists the connection under its name,
// at start and after every reconnect. Invocations the engine sends the worker are never held.
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";

import { codeOf } from "./errors.ts";
import type { SdkClient } from "./sdk-client.ts";
import { asUnit } from "./wide-event.ts";

/** How long, once the connection is open, the gate waits for the engine to list its name. */
export const NAMED_WITHIN = Duration.seconds(3);
const POLL = Duration.millis(5);
// What the engine answers a call its RBAC denies (`engine/src/engine/mod.rs`, iii 0.27).
const DENIED = "FORBIDDEN";

// The SDK keeps on the client, outside its public types, the engine's id for the connection
// (`workerId`, set when `workerregistered` arrives) and a count of socket opens
// (`connectionEpoch`, set when the client is made, one more on every reconnect).
const SdkInternals = Schema.Struct({
  connectionEpoch: Schema.Int,
  workerId: Schema.optional(Schema.NonEmptyString),
});

/** What the gate reads of the SDK client; none when the SDK no longer keeps it. */
export const sdkInternalsOf = Schema.decodeUnknownOption(SdkInternals);

/**
 * How many times `client`'s connection has come back: the SDK's count of socket opens, less the
 * first. The same count the gate tells a new connection by; `fallback` when the SDK keeps none.
 */
export const reconnectsOf =
  (client: SdkClient, fallback: () => number) => (): number =>
    Option.match(sdkInternalsOf(client), {
      onNone: fallback,
      onSome: ({ connectionEpoch }) => Math.max(0, connectionEpoch - 1),
    });

const epochOf = (client: SdkClient) =>
  Option.match(sdkInternalsOf(client), {
    onNone: () => -1,
    onSome: ({ connectionEpoch }) => connectionEpoch,
  });
/** The engine's id for `client`'s connection, once it has one. */
export const workerIdOf = (client: SdkClient) =>
  Option.getOrUndefined(sdkInternalsOf(client))?.workerId;
const connected = (client: SdkClient) =>
  client.getConnectionState() === "connected";

// What `engine::workers::list` answers, as far as the wait reads it.
const WorkerList = Schema.Struct({
  workers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.optional(Schema.NullOr(Schema.String)),
    })
  ),
});
const decodeWorkerList = Schema.decodeUnknownOption(WorkerList);

// After a reconnect the SDK reattaches under the same `workerId`, so a named row with that id
// is the new connection's only because the engine removes the old connection's row before it
// reads the new connection's first frame; the gate relies on that.
const listsNamed = (client: SdkClient, id: string) =>
  Effect.tryPromise({
    // Only the engine's code is read: a refusal ends the wait.
    catch: codeOf,
    try: async () =>
      await client.call({ function_id: "engine::workers::list", payload: {} }),
  }).pipe(
    // A refusal ends the wait; any other failure (a timeout, the engine busy) is asked again.
    Effect.match({
      onFailure: (code): boolean | "refused" =>
        code === DENIED ? "refused" : false,
      onSuccess: (answer): boolean | "refused" =>
        Option.exists(decodeWorkerList(answer), ({ workers }) =>
          workers.some(
            (row) =>
              row.id === id &&
              row.name !== undefined &&
              row.name !== null &&
              row.name !== ""
          )
        ),
    })
  );

// Ask `engine::workers::list` every few milliseconds until it has a row with this connection's
// id and a name. `unlisted` when it has none within `within` (a slow answer counts as none).
// It runs to its bound whether or not a call still waits: at most `within` of polls per
// connection, and a connection the engine never lists ends in `unlisted` once, not a fresh wait
// for every call.
const waitUntilNamed = (client: SdkClient, within: Duration.Input) =>
  Effect.gen(function* poll() {
    while (true) {
      const id = workerIdOf(client);
      const listed = id === undefined ? false : yield* listsNamed(client, id);
      if (listed !== false) {
        return listed === true ? ("named" as const) : listed;
      }
      yield* Effect.sleep(POLL);
    }
  }).pipe(
    Effect.timeoutOption(within),
    Effect.map(Option.getOrElse(() => "unlisted" as const))
  );

// Ends when the connection `epoch` is lost or replaced: its list call would wait for the next
// connection, and the name to wait for is the next connection's.
const lost = (client: SdkClient, epoch: number) =>
  Effect.gen(function* watchLost() {
    while (connected(client) && epochOf(client) === epoch) {
      yield* Effect.sleep(POLL);
    }
    return "lost" as const;
  });

/**
 * Why calls go on without the name: `unlisted` (not listed within `NAMED_WITHIN` of the
 * connection opening), `refused` (the engine denies `engine::workers::list`), `unavailable` (the
 * SDK no longer keeps what the gate reads, so nothing is held). `unanswered`: the engine had not
 * taken the connection when the layer stopped waiting at start; calls stay held.
 */
export type NameGateCode =
  | "unlisted"
  | "refused"
  | "unavailable"
  | "unanswered";

/** One notice from the gate, for the worker's wide events. */
export interface NameGateNotice {
  readonly code: NameGateCode;
  readonly message: string;
}

const MESSAGES: Record<NameGateCode, string> = {
  refused:
    "the engine refused engine::workers::list on this connection, so its calls go on without waiting for it to know this worker's name; they may reach their callee without it",
  unanswered: `the engine did not take the connection within ${Duration.format(NAMED_WITHIN)}; the worker starts, and its calls wait for the engine to know its name, each at most its timeout`,
  unavailable:
    "this iii-sdk keeps no connection count the gate can read, so calls are never held for the engine to know this worker's name; they may reach their callee without it",
  unlisted: `the engine did not list this worker's name within ${Duration.format(NAMED_WITHIN)} of connecting; this connection's calls go on and may reach their callee without it`,
};

export interface NameGate {
  /**
   * Wait until the engine lists the open connection under its name, at most `within`. Succeeds
   * with `true` when calls may go: the name is listed, the wait for it on this connection is over
   * (given up, or the list refused), the gate is unavailable, or it closed with its layer.
   */
  readonly ready: (within: Duration.Input) => Effect.Effect<boolean>;
  /** Say `code` among the gate's notices. */
  readonly notify: (code: NameGateCode) => Effect.Effect<void>;
  /** Each time calls go on without the name, once per connection; read once. */
  readonly notices: Stream.Stream<NameGateNotice>;
}

/**
 * The gate for `client`'s outbound calls. One wait runs at a time, in `Scope`: it waits through
 * an outage for the connection to open, then up to `NAMED_WITHIN` for the name, starting over
 * when that connection is lost or replaced meanwhile, and gives one notice when it gives up.
 */
export const nameGate = (
  client: SdkClient
): Effect.Effect<NameGate, never, Scope.Scope> =>
  Effect.gen(function* makeGate() {
    const scope = yield* Effect.scope;
    const queue = yield* Queue.unbounded<NameGateNotice>();
    const notify = (code: NameGateCode) =>
      Queue.offer(queue, { code, message: MESSAGES[code] }).pipe(Effect.asVoid);
    // Without the SDK's connection count a reconnect cannot be told: hold nothing, and say so.
    const available = Option.isSome(sdkInternalsOf(client));
    if (!available) {
      yield* notify("unavailable");
    }
    // The connection (its count of opens) whose wait is over.
    let settled: number | undefined;
    let stopped = !available;
    let running: Deferred.Deferred<undefined> | undefined;
    // Calls waiting in `ready`. With none while the connection is down, the wait for it stops,
    // so a long outage is not polled for nobody, and the next call starts it again.
    let waiters = 0;
    const wanted = () => waiters > 0;

    const open = () =>
      stopped || (connected(client) && settled === epochOf(client));

    const settle = Effect.gen(function* settleName() {
      while (true) {
        while (!connected(client)) {
          // The engine refused the worker for good: nothing will open, and the connection's
          // watch says why.
          if (client.getFatalError() !== undefined) {
            stopped = true;
            return;
          }
          if (!wanted()) {
            return;
          }
          yield* Effect.sleep(POLL);
        }
        const epoch = epochOf(client);
        const ended = yield* Effect.raceFirst(
          waitUntilNamed(client, NAMED_WITHIN),
          lost(client, epoch)
        );
        if (ended !== "lost") {
          settled = epoch;
          if (ended !== "named") {
            yield* notify(ended);
          }
          return;
        }
      }
    });

    const start = Effect.gen(function* startWait() {
      const done = yield* Deferred.make<undefined>();
      running = done;
      yield* settle.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            stopped = true;
          })
        ),
        Effect.ensuring(
          Effect.suspend(() => {
            running = undefined;
            return Deferred.succeed(done, undefined);
          })
        ),
        Effect.forkIn(scope)
      );
      return done;
    });

    return {
      notices: Stream.fromQueue(queue),
      notify,
      ready: (within) =>
        Effect.gen(function* untilOpen() {
          while (!open()) {
            yield* Deferred.await(running ?? (yield* start));
          }
        }).pipe(
          Effect.timeoutOption(within),
          Effect.map(Option.isSome),
          Effect.ensuring(
            Effect.sync(() => {
              waiters -= 1;
            })
          ),
          (waiting) =>
            Effect.suspend(() => {
              waiters += 1;
              return waiting;
            })
        ),
    };
  });

/** The `action` of the gate's wide events. */
export const NAME_GATE_ACTION = "iii-effect::connection";

/** The name gate's notices, from the connection to the layer that makes them wide events. */
export class GateNotices extends Context.Service<
  GateNotices,
  Stream.Stream<NameGateNotice>
>()("iii-effect/GateNotices") {}

// Each time the gate lets calls go without the worker's name, one wide event at `warn`, with its
// code in `iii.name_gate`, so a fail-open on a live engine can be found in its logs. Built above
// the loggers: a notice given while the connection was made waits in the gate's queue till then.
export const nameGateEvents = (name: string) =>
  Layer.effectDiscard(
    Effect.gen(function* noticeEvents() {
      const notices = yield* GateNotices;
      yield* Effect.forkScoped(
        Stream.runForEach(notices, (notice) =>
          // Logged in words on purpose: the name gate's own sentence.
          Effect.logWarning(notice.message).pipe(
            asUnit(NAME_GATE_ACTION, {
              iii: { name_gate: notice.code, worker: name },
            })
          )
        )
      );
    })
  );
