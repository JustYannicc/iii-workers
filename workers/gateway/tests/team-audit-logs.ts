import { Deferred, Effect, PubSub, Schema, Stream } from "effect";
import { call, testLayer, waitFor } from "iii-effect";

import { onLog } from "../../events/src/recorder.ts";

const decodeLog = Schema.decodeUnknownSync(
  Schema.Struct({
    message: Schema.String,
    data: Schema.Struct({
      "evlog.wide_event": Schema.Literal(true),
      "admin.proof": Schema.String,
    }),
  })
);

const logRecord = (input: ReturnType<typeof decodeLog>, time: number) => {
  const { message, data } = input;
  return { attributes: data, body: message, timestamp_unix_nano: time * 1e6 };
};

// Only the engine is simulated. Take a snapshot at list time so a live
// resend can reach the observer while the original list reply is in flight.
export const engineLogs = Effect.gen(function* engineLogs() {
  const reconnects = yield* PubSub.unbounded<undefined>({ replay: 1 });
  const release = yield* Deferred.make<undefined>();
  const logs: ReturnType<typeof logRecord>[] = [];
  const live: typeof logs = [];
  const scans: number[] = [];
  const target = onLog("events::on-log");
  let registered = false;
  let listening = false;
  let hold = false;
  let sends = 0;
  const engine = testLayer({
    reconnects: Stream.fromPubSub(reconnects),
    onObserve: ({ source, target: id }) => {
      registered =
        source.function_id === "observability::on-log" && id === target.id;
    },
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId === "engine::observers::get") {
        return Effect.succeed({ dropped: {} });
      }
      if (functionId === "engine::logs::list") {
        const snapshot = { logs: [...logs] };
        scans.push(snapshot.logs.length);
        return hold
          ? Deferred.await(release).pipe(Effect.as(snapshot))
          : Effect.succeed(snapshot);
      }
      if (functionId === "engine::log::info") {
        sends += 1;
        const record = logRecord(decodeLog(payload), Date.now() + sends);
        logs.unshift(record);
        if (registered && listening) {
          live.push(record);
        }
        return Effect.succeed(null);
      }
      return proceed;
    },
  });
  const dispatch = Effect.gen(function* dispatch() {
    for (const input of live.splice(0)) {
      yield* call(target, { input });
    }
  });
  const reconnect = (pause = false) =>
    Effect.gen(function* reconnectObserver() {
      hold = pause;
      listening = true;
      yield* PubSub.publish(reconnects, undefined);
      yield* waitFor(
        "recorder requested recent logs again",
        () => scans.length === 2
      );
    });
  return {
    engine,
    dispatch,
    logs,
    scans,
    reconnect,
    resume: Deferred.succeed(release, undefined),
    sends: () => sends,
    ready: waitFor(
      "observer registered and initial scan taken",
      () => registered && scans.length === 1
    ),
  };
});
