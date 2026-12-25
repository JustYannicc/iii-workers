// Which worker a connection is, as the engine has it. The engine sends the caller's connection id
// with every call, a new one for each connection, and its list says which worker, in which
// namespace, that connection registered as. A worker's identity in iii is its namespace and its
// name together, so both are compared with what this worker expects.
import {
  Clock,
  Config,
  Duration,
  Effect,
  Option,
  Schema,
  Semaphore,
} from "effect";

import type { CallFailed } from "./failures.ts";

/** The engine's namespace for a worker that declares none. */
export const DEFAULT_NAMESPACE = "default";

/** The namespace this worker is in: `III_NAMESPACE`, as the SDK reads it. */
export const ownNamespace = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) => named.trim() || DEFAULT_NAMESPACE),
  Effect.orElseSucceed(() => DEFAULT_NAMESPACE)
);

/**
 * What the engine says of a caller: `recognised` when its connection is the worker of that name in
 * this worker's namespace, `elsewhere` when it is not, `unidentified` when the call names no
 * connection, `unanswered` when the engine could not be asked in time.
 */
export type Recognition =
  | "recognised"
  | "elsewhere"
  | "unidentified"
  | "unanswered";

/** How long a call waits for the engine to say who made it, a wait for others' questions included. */
export const ANSWERED_WITHIN = Duration.seconds(5);

/** How many connections are remembered; the one asked about longest ago goes first. */
export const REMEMBERED = 1000;

/** How long a caller the engine does not have as that worker here is not asked about again. */
export const NOT_AGAIN_WITHIN = Duration.seconds(10);

/**
 * The name on a call the engine makes itself: a cron tick, an event of its own. It comes with no
 * connection, and every call of a connection comes with one.
 */
const ENGINE = "iii-engine";

const LIST = "engine::workers::list";
const INFO = "engine::workers::info";
/** What the engine answers when no worker has the name in the namespace. */
const NOT_FOUND = "NOT_FOUND";

const Row = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  namespace: Schema.String,
});
const decodeRow = Schema.decodeUnknownOption(Row);
const decodeList = Schema.decodeUnknownOption(
  Schema.Struct({ workers: Schema.Array(Schema.Unknown) })
);
const decodeInfo = Schema.decodeUnknownOption(
  Schema.Struct({ worker: Schema.Unknown })
);

/** Sends the engine one question: its list, or who has a name in a namespace. */
export type AskEngine = (
  functionId: string,
  payload: { readonly name?: string; readonly namespace?: string }
) => Effect.Effect<unknown, CallFailed>;

export interface CallerDirectory {
  /** Whether connection `id` is the worker `name` in this worker's namespace. */
  readonly recognise: (
    id: string | undefined,
    name: string | undefined
  ) => Effect.Effect<Recognition>;
}

/**
 * The directory of one worker. An answer is remembered by connection id: an id is never given
 * twice, and a connection stays in its namespace. It can register again under another name, so the
 * name is remembered with it, and a call under another one asks again. A caller that was not found is
 * remembered for a while, and nothing of a question that got no answer.
 */
export const callerDirectory = (
  ask: AskEngine,
  namespace: string
): CallerDirectory => {
  // `until`: when a caller that was not found is asked about again; never for what a row says.
  const known = new Map<
    string,
    {
      readonly name: string;
      readonly found: "recognised" | "elsewhere";
      readonly until: number;
    }
  >();
  const keep = (
    id: string,
    name: string,
    found: "recognised" | "elsewhere",
    until: number
  ) => {
    known.delete(id);
    known.set(id, { found, name, until });
    for (const oldest of known.keys()) {
      if (known.size <= REMEMBERED) {
        break;
      }
      known.delete(oldest);
    }
  };
  const remember = ({ id, name, namespace: at }: typeof Row.Type) => {
    keep(
      id,
      name,
      at === namespace ? "recognised" : "elsewhere",
      Number.POSITIVE_INFINITY
    );
  };
  const recall = (id: string, name: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const kept = known.get(id);
        return kept?.name === name && kept.until > now ? kept.found : undefined;
      })
    );

  // The list answers for every ordinary worker at once. It leaves out connections that gave no
  // process id, the console's pages among them; those are found by name and namespace.
  const look = Effect.fnUntraced(function* look(id: string, name: string) {
    // Another call may have asked while this one waited its turn.
    const meanwhile = yield* recall(id, name);
    if (meanwhile !== undefined) {
      return meanwhile;
    }
    const listed = decodeList(yield* ask(LIST, {}));
    if (Option.isNone(listed)) {
      return "unanswered";
    }
    for (const row of listed.value.workers) {
      Option.map(decodeRow(row), remember);
    }
    const fromList = yield* recall(id, name);
    if (fromList !== undefined) {
      return fromList;
    }
    const answer = yield* ask(INFO, { name, namespace }).pipe(
      Effect.catchIf(
        ({ code }) => code === NOT_FOUND,
        () => Effect.succeed({ worker: undefined })
      )
    );
    const info = decodeInfo(answer);
    if (Option.isNone(info)) {
      return "unanswered";
    }
    // Whoever holds the name here is worth remembering, the caller or not.
    Option.map(decodeRow(info.value.worker), remember);
    const byName = yield* recall(id, name);
    if (byName !== undefined) {
      return byName;
    }
    keep(
      id,
      name,
      "elsewhere",
      (yield* Clock.currentTimeMillis) + Duration.toMillis(NOT_AGAIN_WITHIN)
    );
    return "elsewhere" as const;
  });

  // One question at a time, so a burst of calls from a new connection asks once.
  const turn = Semaphore.makeUnsafe(1);
  return {
    recognise: Effect.fnUntraced(function* recognise(id, name) {
      if (name === undefined || name === "") {
        return "unidentified" as const;
      }
      if (id === undefined || id === "") {
        return name === ENGINE
          ? ("recognised" as const)
          : ("unidentified" as const);
      }
      return (
        (yield* recall(id, name)) ??
        (yield* look(id, name).pipe(
          Semaphore.withPermits(turn, 1),
          Effect.timeoutOption(ANSWERED_WITHIN),
          Effect.map(Option.getOrElse(() => "unanswered" as const)),
          Effect.orElseSucceed(() => "unanswered" as const)
        ))
      );
    }),
  };
};
