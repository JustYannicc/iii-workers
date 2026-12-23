// One open connection to T3 Code, and the calls it takes. It lives as long as its scope; `t3.ts`
// opens a new one whenever T3 comes back.
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  Deferred,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import { Socket } from "effect/socket";

import { T3Away, T3Refused } from "./failures.ts";
import { listItem, T3Calls } from "./wire.ts";
import type { Command, LaunchRequest, ListItem } from "./wire.ts";

export interface T3Link {
  /** Sends one command (`message.dispatch`, `run.interrupt`, `runtime-request.respond`, …). */
  readonly dispatch: (
    command: Command
  ) => Effect.Effect<{ readonly sequence: number }, T3Away | T3Refused>;
  /** Starts a thread, with its first message. */
  readonly launch: (
    launch: LaunchRequest
  ) => Effect.Effect<
    { readonly resumed: boolean; readonly threadId: string },
    T3Away | T3Refused
  >;
  /** T3's projects and threads: all of them first, then each change. */
  readonly list: Stream.Stream<ListItem, T3Away | T3Refused>;
  /** Done once T3 is gone. */
  readonly lost: Effect.Effect<void>;
  /** One thread: a snapshot of all of it first, then each event, as T3 sends them. */
  readonly thread: (
    threadId: string
  ) => Stream.Stream<unknown, T3Away | T3Refused>;
}

const readListItem = Schema.decodeUnknownEffect(listItem);

/** T3's refusals keep their tag; a connection that broke during a call is T3 away. */
const failed =
  (call: string) => (error: RpcClientError | { readonly _tag: string }) =>
    error._tag === "RpcClientError"
      ? new T3Away({ reason: "unreachable" })
      : new T3Refused({ call, refusal: error._tag });

// `ws` ends a handshake T3 answered with a status as an error event with this message.
const REFUSED_STATUS = /^Unexpected server response: (?:401|403)$/u;

/** Whether T3 turned the handshake away for its token. */
const turnedAway = ({ reason }: RpcClientError) =>
  reason._tag === "SocketOpenError" &&
  // The event's message is a getter of its class, which a schema does not read.
  Predicate.hasProperty(reason.cause, "message") &&
  Predicate.isString(reason.cause.message) &&
  REFUSED_STATUS.test(reason.cause.message);

/** Opens a connection to T3 at `address` with `token`; fails when T3 does not take it. */
export const openLink = (address: string, token: Redacted.Redacted) =>
  Effect.gen(function* opening() {
    const opened = yield* Deferred.make<true, T3Away>();
    const lost = yield* Deferred.make<true>();
    const socket = Socket.layerWebSocket(address, {
      headers: { authorization: `Bearer ${Redacted.value(token)}` },
    }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));
    const protocol = RpcClient.layerProtocolSocket({
      onTransientError: (error) =>
        Deferred.fail(
          opened,
          new T3Away({ reason: turnedAway(error) ? "refused" : "unreachable" })
        ).pipe(Effect.asVoid),
      // One try: `t3.ts` opens the next one, with the token as it is then.
      retryPolicy: Schedule.recurs(0),
      retryTransientErrors: true,
    }).pipe(
      Layer.provide([socket, RpcSerialization.layerJson]),
      Layer.provide(
        Layer.succeed(RpcClient.ConnectionHooks, {
          onConnect: Deferred.succeed(opened, true),
          onDisconnect: Deferred.succeed(lost, true),
        })
      )
    );
    const context = yield* Layer.build(protocol);
    const calls = yield* RpcClient.make(T3Calls, {
      disableTracing: true,
    }).pipe(Effect.provide(context));
    // `lost` is done a moment before a refused opening says why, so only `opened` is waited for.
    yield* Deferred.await(opened).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.fail(new T3Away({ reason: "unreachable" })),
      })
    );
    const link: T3Link = {
      dispatch: (command) =>
        calls["orchestration.dispatchCommand"](command).pipe(
          Effect.mapError(failed(command.type))
        ),
      launch: (launch) =>
        calls["orchestration.launchThread"](launch).pipe(
          Effect.mapError(failed("launchThread"))
        ),
      list: calls["orchestration.subscribeShell"]({
        requestCompletionMarker: true,
      }).pipe(
        Stream.mapError(failed("subscribeShell")),
        // An item this worker cannot read is said and passed over; the ones after it still count.
        Stream.mapEffect((item) =>
          readListItem(item).pipe(
            Effect.map(Option.some),
            Effect.catchTag("SchemaError", () =>
              Effect.logWarning(
                "T3 Code sent a change of its list this worker cannot read"
              ).pipe(Effect.as(Option.none<ListItem>()))
            )
          )
        ),
        Stream.filter(Option.isSome),
        Stream.map((item) => item.value)
      ),
      lost: Deferred.await(lost).pipe(Effect.asVoid),
      thread: (threadId) =>
        calls["orchestration.subscribeThread"]({
          requestCompletionMarker: true,
          threadId,
        }).pipe(Stream.mapError(failed("subscribeThread"))),
    };
    return link;
  });
