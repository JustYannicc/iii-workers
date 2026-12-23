// One open connection to T3 Code, and the calls it takes. It lives as long as its scope; `t3.ts`
// opens a new one whenever T3 comes back.
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  Cause,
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
import { sayOnChange } from "iii-effect";

import { isShort, line, shortModel, time, whole } from "../limits.ts";
import { T3Away, T3Refused } from "./failures.ts";
import { listItem, project, T3Calls, thread } from "./wire.ts";
import type {
  Command,
  LaunchRequest,
  ListItem,
  Project,
  ServerConfig,
  Thread,
} from "./wire.ts";

export interface T3Link {
  /** T3's agents and their models. */
  readonly config: Effect.Effect<ServerConfig, T3Away | T3Refused>;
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
  /** One thread: a snapshot of its latest part first, then each event, as T3 sends them. */
  readonly thread: (
    threadId: string
  ) => Stream.Stream<unknown, T3Away | T3Refused>;
}

const readSent = Schema.decodeUnknownOption(listItem);
const decodeProject = Schema.decodeUnknownOption(project);
const decodeThread = Schema.decodeUnknownOption(thread);
type Row = Parameters<typeof decodeThread>[0];

const projectOf = (one: Project): Project => ({
  ...one,
  defaultModelSelection:
    shortModel(one.defaultModelSelection ?? undefined) === undefined
      ? null
      : one.defaultModelSelection,
  title: line(one.title),
  workspaceRoot: whole(one.workspaceRoot),
});

const MOST_AGENTS = 50;
const MOST_MODELS = 500;

/** T3's agents and models, for the console's picker. */
const configOf = ({ providers }: ServerConfig): ServerConfig => ({
  providers: providers
    .filter(({ instanceId }) => isShort(instanceId))
    .slice(0, MOST_AGENTS)
    .map((one) => ({
      ...one,
      displayName: line(one.displayName ?? one.instanceId),
      models: one.models
        .filter(({ slug }) => isShort(slug))
        .slice(0, MOST_MODELS)
        .map((model) => ({ ...model, name: line(model.name) })),
    })),
});
const timeOrNone = (at: string | null | undefined) =>
  at === null || at === undefined ? null : time(at);
const threadOf = (one: Thread): Thread => ({
  ...one,
  status: line(one.status),
  title: line(one.title),
  lastVisitedAt: timeOrNone(one.lastVisitedAt),
  settledAt: timeOrNone(one.settledAt),
  updatedAt: time(one.updatedAt),
});
const readProject = (row: Row) =>
  decodeProject(row).pipe(Option.map(projectOf));
const readThread = (row: Row) => decodeThread(row).pipe(Option.map(threadOf));

/** Said once: whoever sends such rows could fill the log as well. */
const sayUnread = sayOnChange(
  "reading the list of T3 Code",
  "it holds something this worker cannot read, which is left out"
);

/** One item of T3's list; none for one this worker cannot read, which it says and passes over. */
const readListItem = (
  item: Parameters<typeof readSent>[0]
): Effect.Effect<Option.Option<ListItem>> =>
  Effect.gen(function* reading() {
    const sent = Option.getOrUndefined(readSent(item));
    if (sent === undefined) {
      yield* sayUnread;
      return Option.none();
    }
    if (sent.kind === "project.updated") {
      return Option.some({ ...sent, project: projectOf(sent.project) });
    }
    if (sent.kind === "thread.updated") {
      return Option.some({ ...sent, thread: threadOf(sent.thread) });
    }
    if (sent.kind !== "snapshot") {
      return Option.some(sent);
    }
    const { snapshot } = sent;
    const projects = snapshot.projects.flatMap((row) =>
      Option.toArray(readProject(row))
    );
    const threads = snapshot.threads.flatMap((row) =>
      Option.toArray(readThread(row))
    );
    const unread =
      snapshot.projects.length +
      snapshot.threads.length -
      projects.length -
      threads.length;
    if (unread > 0) {
      yield* sayUnread;
    }
    return Option.some(
      sent.resolvedRepositoryIdentityRoots === undefined
        ? { kind: "whole" as const, projects, threads }
        : { kind: "projects" as const, projects }
    );
  });

/** What T3 answers when it broke on a call: it may or may not have done it. */
export const BROKE = "InternalError";

/** A tag of T3's; anything else could be a text of any length, which would reach the log. */
const TAG = /^\w{1,60}$/u;

/** T3's refusals keep their tag; a connection that broke during a call is T3 away. */
const failed =
  (call: string) =>
  (error: RpcClientError | { readonly _tag: string }): T3Away | T3Refused => {
    switch (error._tag) {
      case "RpcClientError": {
        return new T3Away({ reason: "unreachable" });
      }
      // The token is good but may not do this: only a person can issue another one.
      case "EnvironmentAuthorizationError": {
        return new T3Away({ reason: "refused" });
      }
      default: {
        return new T3Refused({
          call,
          refusal: TAG.test(error._tag) ? error._tag : "Unknown",
        });
      }
    }
  };

/**
 * The end of a call as one of this worker's failures. T3 sends its own defects and interruptions
 * as the end of a call, on a connection that stays open.
 */
const endOf =
  (call: string) =>
  (
    cause: Cause.Cause<RpcClientError | { readonly _tag: string }>
  ): T3Away | T3Refused =>
    Option.match(Cause.findErrorOption(cause), {
      onNone: () => new T3Refused({ call, refusal: BROKE }),
      onSome: failed(call),
    });

/** The largest single message taken from T3: far above its snapshots, which it keeps near 1 MB. */
const LARGEST = 33_554_432;

// `ws` ends a handshake T3 answered with a status as an error event with this message.
const REFUSED_STATUS = /^Unexpected server response: (?:401|403)$/u;

/** Whether T3 turned the handshake away for its token. */
const turnedAway = ({ reason }: RpcClientError) =>
  reason._tag === "SocketOpenError" &&
  // The event's message is a getter of its class, which a schema does not read.
  Predicate.hasProperty(reason.cause, "message") &&
  Predicate.isString(reason.cause.message) &&
  REFUSED_STATUS.test(reason.cause.message);

// What a header takes and T3's tokens are made of.
const TOKEN = /^[\w.~+/=-]+$/u;

/** Opens a connection to T3 at `address` with `token`; fails when T3 does not take it. */
export const openLink = (address: string, token: Redacted.Redacted) =>
  Effect.gen(function* opening() {
    const secret = Redacted.value(token).trim();
    if (!TOKEN.test(secret)) {
      return yield* new T3Away({ reason: "bad_token" });
    }
    const opened = yield* Deferred.make<true, T3Away>();
    const lost = yield* Deferred.make<true>();
    const socket = Socket.layerWebSocket(address).pipe(
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor)(
          (url) =>
            new NodeWS.WebSocket(url, {
              headers: { authorization: `Bearer ${secret}` },
              maxPayload: LARGEST,
            })
        )
      )
    );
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
      config: calls["server.getConfig"]({}).pipe(
        Effect.map(configOf),
        Effect.catchCause((cause) => Effect.fail(endOf("getConfig")(cause)))
      ),
      dispatch: (command) =>
        calls["orchestration.dispatchCommand"](command).pipe(
          Effect.catchCause((cause) => Effect.fail(endOf(command.type)(cause)))
        ),
      launch: (launch) =>
        calls["orchestration.launchThread"](launch).pipe(
          Effect.catchCause((cause) =>
            Effect.fail(endOf("launchThread")(cause))
          )
        ),
      list: calls["orchestration.subscribeShell"]({
        requestCompletionMarker: true,
      }).pipe(
        Stream.catchCause((cause) =>
          Stream.fail(endOf("subscribeShell")(cause))
        ),
        Stream.mapEffect(readListItem),
        Stream.filter(Option.isSome),
        Stream.map((item) => item.value)
      ),
      lost: Deferred.await(lost).pipe(Effect.asVoid),
      thread: (threadId) =>
        calls["orchestration.subscribeThread"]({
          acceptBoundedSnapshot: true,
          requestCompletionMarker: true,
          threadId,
        }).pipe(
          Stream.catchCause((cause) =>
            Stream.fail(endOf("subscribeThread")(cause))
          )
        ),
    };
    return link;
  });
