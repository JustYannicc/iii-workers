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

/** The name iii's console connects a tab under: `browser:` and a random part. */
export const CONSOLE_PREFIX = "browser:";

/** The namespace this worker is in: `III_NAMESPACE`, as the SDK reads it. */
export const ownNamespace = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) => named.trim() || DEFAULT_NAMESPACE),
  Effect.orElseSucceed(() => DEFAULT_NAMESPACE)
);

/**
 * What the engine says of a caller: `recognised` when its connection is the worker of that name in
 * this worker's namespace, `console` when it is a console's page in the namespace the worker takes
 * pages from (`layer({ pagesFrom })`), `elsewhere` when it is neither, `unidentified` when the call
 * names no connection, `unanswered` when the engine could not be asked in time.
 */
export type Recognition =
  | "recognised"
  | "console"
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

/** What an answer of the engine's settles about a connection. */
type Found = Exclude<Recognition, "unidentified" | "unanswered">;

/** A caller: the name the engine has for it, and what its connection is to this worker. */
export interface Caller {
  readonly name: string | undefined;
  readonly recognition: Recognition;
}

export interface CallerDirectory {
  /** What connection `id`, calling under `name`, is to this worker. */
  readonly recognise: (
    id: string | undefined,
    name: string | undefined
  ) => Effect.Effect<Recognition>;
  /**
   * Who connection `id` is, for a call that came without its caller's name, as one made right after
   * connecting can. A connection the engine's list has no name for is `unanswered`: it may be any
   * worker's, and has its name a moment later.
   */
  readonly lookUp: (id: string | undefined) => Effect.Effect<Caller>;
}

/**
 * The directory of one worker. An answer is remembered by connection id: an id is never given
 * twice, and a connection stays in its namespace. It can register again under another name, so the
 * name is remembered with it, and a call under another one asks again. A caller that was not found is
 * remembered for a while, and nothing of a question that got no answer.
 *
 * `pagesFrom` is one more namespace, of which only a console's pages count, and as `console` only.
 */
export const callerDirectory = (
  ask: AskEngine,
  namespace: string,
  pagesFrom?: string
): CallerDirectory => {
  // `until`: when a caller that was not found is asked about again; never for what a row says.
  const known = new Map<
    string,
    {
      readonly name: string;
      readonly found: Found;
      readonly until: number;
    }
  >();
  const keep = (id: string, name: string, found: Found, until: number) => {
    known.delete(id);
    known.set(id, { found, name, until });
    for (const oldest of known.keys()) {
      if (known.size <= REMEMBERED) {
        break;
      }
      known.delete(oldest);
    }
  };
  const foundAt = (at: string, name: string): Found => {
    if (at === namespace) {
      return "recognised";
    }
    return at === pagesFrom && name.startsWith(CONSOLE_PREFIX)
      ? "console"
      : "elsewhere";
  };
  const remember = ({ id, name, namespace: at }: typeof Row.Type) => {
    keep(id, name, foundAt(at, name), Number.POSITIVE_INFINITY);
  };
  const recall = (id: string, name: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const kept = known.get(id);
        return kept?.name === name && kept.until > now ? kept.found : undefined;
      })
    );

  // How many times the list was asked for, so a call that waited its turn can tell whether the
  // engine was asked since it came.
  let lists = 0;
  /** Remembers every worker on the engine's list; `false` when the answer is no list. */
  const readList = Effect.suspend(() => {
    lists += 1;
    return ask(LIST, {});
  }).pipe(
    Effect.map((answer) => {
      const listed = decodeList(answer);
      if (Option.isNone(listed)) {
        return false;
      }
      for (const row of listed.value.workers) {
        Option.map(decodeRow(row), remember);
      }
      return true;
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
    if (!(yield* readList)) {
      return "unanswered";
    }
    const fromList = yield* recall(id, name);
    if (fromList !== undefined) {
      return fromList;
    }
    const places =
      pagesFrom !== undefined && foundAt(pagesFrom, name) === "console"
        ? [namespace, pagesFrom]
        : [namespace];
    for (const place of places) {
      const answer = yield* ask(INFO, { name, namespace: place }).pipe(
        Effect.catchIf(
          ({ code }) => code === NOT_FOUND,
          () => Effect.succeed({ worker: undefined })
        )
      );
      const info = decodeInfo(answer);
      if (Option.isNone(info)) {
        return "unanswered";
      }
      // Whoever holds the name there is worth remembering, the caller or not.
      Option.map(decodeRow(info.value.worker), remember);
      const byName = yield* recall(id, name);
      if (byName !== undefined) {
        return byName;
      }
    }
    keep(
      id,
      name,
      "elsewhere",
      (yield* Clock.currentTimeMillis) + Duration.toMillis(NOT_AGAIN_WITHIN)
    );
    return "elsewhere" as const;
  });

  /** The remembered worker of connection `id`, whatever name it has. */
  const named = (id: string): Caller | undefined => {
    const kept = known.get(id);
    return kept?.until === Number.POSITIVE_INFINITY
      ? { name: kept.name, recognition: kept.found }
      : undefined;
  };
  const NAMELESS: Caller = { name: undefined, recognition: "unanswered" };
  // One question at a time, so a burst of calls from a new connection asks once.
  const turn = Semaphore.makeUnsafe(1);
  // A list asked for after this call came answers it too: calls without a name, which nothing but
  // the list tells apart, never queue up one question each in front of the others.
  const find = Effect.fnUntraced(function* find(id: string) {
    const remembered = named(id);
    if (remembered !== undefined) {
      return remembered;
    }
    const before = lists;
    yield* Effect.suspend(() =>
      named(id) === undefined && lists === before
        ? Effect.asVoid(readList)
        : Effect.void
    ).pipe(Semaphore.withPermits(turn, 1));
    return named(id) ?? NAMELESS;
  });
  return {
    lookUp: (id) =>
      id === undefined || id === ""
        ? Effect.succeed({ name: undefined, recognition: "unidentified" })
        : find(id).pipe(
            Effect.timeoutOption(ANSWERED_WITHIN),
            Effect.map(Option.getOrElse(() => NAMELESS)),
            Effect.orElseSucceed(() => NAMELESS)
          ),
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
