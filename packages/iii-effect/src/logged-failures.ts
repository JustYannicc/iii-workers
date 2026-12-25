// What a log entry or an event's field says of a failure handed to it: its name. A handler logs a
// whole failure or cause (`Effect.logError("not saved", cause)`), and a logger writes the error's
// message, which holds the failure's fields. Every logger of a worker gets the entry through here
// first, so the wide event and what is printed say the tag, and a defect as a span says it (wire.ts).
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Logger,
  Option,
  Predicate,
  References,
  Result,
} from "effect";
import type { Fiber } from "effect";

import { collectionOf } from "./collection-items.ts";
import { expectedError, isExpectedError } from "./errors.ts";
import { isRecord } from "./is-record.ts";
import { payloadsOffTraces } from "./payloads-off.ts";
import { failureKind, failureName, isTagged } from "./said-once.ts";
import { defectOf } from "./wire.ts";

type Raised = Cause.Die["defect"];

const MAX_DEPTH = 12;
// What `jsonSafe` puts for a cycle or past its depth, and for a getter that throws.
const CUT = "[Truncated]";
const UNREADABLE = "[Unreadable]";

/**
 * An error as a record may hold it: a typed failure's name alone, and with payloads off a defect
 * without its words. One already named (the logger's, on its way to the event) stays as it is, and
 * with payloads on so does a defect: its cause and stack are what a person debugs by. A proxy that
 * throws when it is looked at is one word.
 */
export const loggable = (error: Raised): Raised => {
  try {
    if (error instanceof Error && isExpectedError(error)) {
      return error;
    }
    if (isTagged(error)) {
      return expectedError(error);
    }
    return payloadsOffTraces() ? defectOf(error) : error;
  } catch {
    return UNREADABLE;
  }
};

const cleanCause = (cause: Cause.Cause<unknown>): Cause.Cause<unknown> =>
  Cause.fromReasons(
    cause.reasons.map((reason) => {
      if (Cause.isFailReason(reason)) {
        return Cause.makeFailReason(loggable(reason.error));
      }
      return Cause.isDieReason(reason)
        ? Cause.makeDieReason(loggable(reason.defect))
        : reason;
    })
  );

/** An error in a field or beside a line's text: its name, or the one word a defect is left with. */
const errorSaid = (error: Error): Raised => {
  if (isTagged(error)) {
    return failureName(error);
  }
  const said = loggable(error);
  return said === error || !(said instanceof Error) ? error : said.message;
};

/** What an Effect wrapper holds; undefined for anything else. */
const heldBy = (value: Raised): { readonly held: Raised } | undefined => {
  if (Exit.isExit(value)) {
    return { held: Exit.isSuccess(value) ? value.value : value.cause };
  }
  if (Result.isResult(value)) {
    return { held: Result.isSuccess(value) ? value.success : value.failure };
  }
  return Option.isOption(value) && Option.isSome(value)
    ? { held: value.value }
    : undefined;
};

type Fields = Readonly<Record<PropertyKey, Raised>>;

/** Whether `value` is walked: a list or an object, but no bytes. */
const isWalked = (value: Raised): value is Fields =>
  (Array.isArray(value) || Predicate.isObject(value)) &&
  !ArrayBuffer.isView(value);

/**
 * What is directly in `value`, its `toJSON` too, which whoever writes it reads. A getter or a proxy
 * may throw.
 */
const partsOf = (value: Fields): readonly Raised[] => {
  const wrapper = heldBy(value);
  return wrapper === undefined
    ? (collectionOf(value)?.items ?? [
        value.toJSON,
        ...Object.keys(value).map((key) => value[key]),
      ])
    : [wrapper.held];
};

/**
 * Whether a record of `value` needs another in its place: it holds a failure, something that
 * cannot be read, or more levels than an event keeps. One look adds what it met to `seen`, so when
 * the answer is no, nothing in `seen` holds any of these.
 */
const needsNaming = (
  value: Raised,
  depth: number,
  clean: ReadonlySet<Raised>,
  seen: Set<Raised>
): boolean => {
  try {
    if (Cause.isCause(value)) {
      return true;
    }
    if (value instanceof Error) {
      return errorSaid(value) !== value;
    }
    if (!isWalked(value) || clean.has(value) || seen.has(value)) {
      return false;
    }
    if (depth > MAX_DEPTH) {
      return true;
    }
    seen.add(value);
    return partsOf(value).some((part) =>
      needsNaming(part, depth + 1, clean, seen)
    );
  } catch {
    return true;
  }
};

/** Where a walk is. */
interface Walk {
  /** What holds no failure, however deep, and is written as it is. */
  readonly clean: Set<Raised>;
  /** The objects the walk is inside of. */
  readonly inside: readonly Raised[];
  /** What each object came to at each depth. */
  readonly said: Map<Raised, Raised>[];
}

const isClean = (value: Raised, { clean, inside }: Walk): boolean => {
  const seen = new Set<Raised>();
  if (needsNaming(value, inside.length, clean, seen)) {
    return false;
  }
  for (const met of seen) {
    clean.add(met);
  }
  return true;
};

/** `value` with the failures in it named. Nothing in it can make this throw. */
const named = (value: Raised, walk: Walk): Raised => {
  try {
    if (Cause.isCause(value)) {
      return failureKind(value);
    }
    if (value instanceof Error) {
      return errorSaid(value);
    }
    if (!isWalked(value)) {
      return value;
    }
    // A cycle cut here can be written where the whole could not: a logger that printed
    // `[object Object]` for it now prints its other fields too.
    if (walk.inside.includes(value)) {
      return CUT;
    }
    const depth = walk.inside.length;
    const atDepth = walk.said[depth] ?? new Map<Raised, Raised>();
    walk.said[depth] = atDepth;
    if (atDepth.has(value)) {
      return atDepth.get(value);
    }
    if (isClean(value, walk)) {
      return value;
    }
    const said =
      depth > MAX_DEPTH
        ? CUT
        : rebuilt(value, { ...walk, inside: [...walk.inside, value] });
    atDepth.set(value, said);
    return said;
  } catch {
    return UNREADABLE;
  }
};

/** A field with the failures in it named, or the word for one whose getter throws. */
const fieldSaid = (value: Fields, key: string, walk: Walk): Raised => {
  try {
    return named(value[key], walk);
  } catch {
    return UNREADABLE;
  }
};

/** `value` made again with the failures in it named. */
const rebuilt = (value: Fields, walk: Walk): Raised => {
  const wrapper = heldBy(value);
  if (wrapper !== undefined) {
    return named(wrapper.held, walk);
  }
  const collection = collectionOf(value);
  if (collection !== undefined) {
    return collection.remade((item) => named(item, walk));
  }
  // What an object says of itself as JSON is all of it that may be written: a request's keeps its
  // credentials out, which its own fields do not. An error it wrote out there itself, as Effect's
  // `Ref` and `Trie` do, is not seen; neither is one that only `toJSON` shows, on a first look.
  const { toJSON } = value;
  const speaks = Predicate.isFunction(toJSON);
  const json: Raised = speaks ? toJSON.call(value) : value;
  if (json !== value) {
    return named(json, walk);
  }
  // Without a `toJSON` of its own, which would answer with the object this is made from.
  const keys = Object.keys(value).filter(
    (key) => !(speaks && key === "toJSON")
  );
  return Object.fromEntries(
    keys.map((key) => [key, fieldSaid(value, key, walk)])
  );
};

/**
 * `value` as a record may hold it: each failure, error or cause in it, however deep, as its name.
 * A value with none in it is handed back itself, since evlog tells a field set again by identity.
 */
export const namingWithin = (value: Raised): Raised =>
  named(value, { clean: new Set(), inside: [], said: [] });

/** `fiber`, its log annotations with the failures in them named: a logger reads them from it. */
const annotatedByName = (
  fiber: Fiber.Fiber<unknown, unknown>
): Fiber.Fiber<unknown, unknown> => {
  const annotations = fiber.getRef(References.CurrentLogAnnotations);
  const said = namingWithin(annotations);
  if (said === annotations || !isRecord(said)) {
    return fiber;
  }
  const context = Context.add(
    fiber.context,
    References.CurrentLogAnnotations,
    said
  );
  // `getRef` reads the fiber's own `context`, which is this one for whoever is handed the proxy.
  return new Proxy(fiber, {
    get: (target, property): Raised => {
      if (property === "context") {
        return context;
      }
      return Predicate.hasProperty(target, property)
        ? target[property]
        : undefined;
    },
  });
};

/** `logger`, handed each entry with the failures in it named. */
const naming = (logger: Logger.Logger<unknown, unknown>) =>
  Logger.make((options) =>
    logger.log({
      ...options,
      cause: cleanCause(options.cause),
      fiber: annotatedByName(options.fiber),
      message: namingWithin(options.message),
    })
  );

/** The loggers in the context, each naming failures rather than quoting them. */
export const namingLoggers = Layer.effect(
  Logger.CurrentLoggers,
  Effect.map(
    Effect.service(Logger.CurrentLoggers),
    (loggers) => new Set([...loggers].map(naming))
  )
);
