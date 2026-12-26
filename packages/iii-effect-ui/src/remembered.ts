// What a page's reads last answered, kept in the tab's memory while nobody looks at the page, so the
// page shows it at once when the person comes back. Only answers are kept: the page's registry, and
// with it everything typed, a sign-in under way and every timer, still ends when the page closes.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { CallFailed } from "iii-effect/contract";

import { randomId } from "./random-id.ts";

/** How long an answer is kept once the visit that read it is over. */
const KEPT_FOR_MS = 60 * 60 * 1000;
/**
 * How often what is kept is held against the clock. Not one timer per answer: a timer stands still
 * while the computer sleeps, and what a night has passed over must go when it wakes.
 */
const SWEEP_MS = 60 * 1000;
/** The most answers kept; the one shown longest ago goes first. */
const MOST_ANSWERS = 200;

/** An answer a memory holds on to until it drops it. */
interface Held {
  readonly drop: () => void;
  readonly inUse: () => boolean;
  /** The atom it belongs to: an `Atom.family` keeps its members only while something holds them. */
  readonly owner: Atom.Atom<unknown>;
  /** The visits that show it: what is on screen stays there for as long as its page is open. */
  readonly shownIn: WeakSet<Visit>;
  /** When the visit that read it last showed it, in epoch milliseconds. */
  usedAt: number;
}

/** Whether it is too old, and not on screen. A clock set back by more than a sweep counts too. */
const isExpired = ({ inUse, usedAt }: Held): boolean => {
  const idle = Date.now() - usedAt;
  return !inUse() && (idle >= KEPT_FOR_MS || idle < -SWEEP_MS);
};

/** What a memory listens for by itself, page open or not: see `ConsolePage`. */
export interface Watch {
  /** What makes a page's answers another thing's: `forgetOn`. */
  readonly forgetOn: readonly string[];
  readonly iii: ExtensionIii;
  /** What outdates the answers that depend on it: `outdateOn`. */
  readonly outdateOn: readonly string[];
}

/** Which answers one page script keeps for one engine client, and until when. */
export interface Memory {
  /** A call of `functionId` began: what depends on it is outdated. */
  readonly changed: (functionId: string) => void;
  /**
   * It ended. An open page hears of it as an observer, and reads again; what no page heard, or what
   * failed and may have changed something all the same, outdates what was read during the call.
   */
  readonly ended: (functionId: string, answered: boolean) => void;
  /** How often everything became another thing's. What was read before is not to be shown again. */
  readonly clearings: () => number;
  readonly forget: (held: Held) => void;
  /**
   * A page is open until the returned function says it closed. What `watch` names is observed for as
   * long as anything is kept: a call of `forgetOn` clears everything, page open or not, and one of
   * `outdateOn` counts while no page is open: an open one hears what its reads observe, and reads
   * again.
   */
  readonly hold: (watch?: Watch) => () => void;
  /** Keeps `held`, as the one shown last. */
  readonly keep: (held: Held) => void;
  /** Runs `listener` when everything is cleared, until the returned function is called. */
  readonly onClear: (listener: () => void) => () => void;
  /**
   * Rises when one of `functionIds` changed something. An answer with a lower one is outdated. For
   * those in `unheard` it rises when a call ends too, since no observer tells a page of them.
   */
  readonly stamp: (
    functionIds: readonly string[],
    unheard: readonly string[]
  ) => number;
}

/**
 * Runs `clear` on every call of `forgetOn`, `outdated` on every one of `outdateOn`, and `missed`
 * when the connection is lost: the engine tells an observer that is away nothing, then or later.
 * Undefined where the console cannot say.
 */
const observing = (
  { forgetOn, iii, outdateOn }: Watch,
  clear: () => void,
  missed: () => void,
  outdated: (functionId: string) => void
): (() => void) | undefined => {
  const ends: (() => void)[] = [];
  const end = () => {
    for (const stop of ends) {
      stop();
    }
  };
  // Each on its own: when the console refuses the next one, those before it still end.
  const until = (stop: () => void) => {
    ends.push(stop);
  };
  const listen = (functionId: string, onCall: () => void) => {
    const own = `iii-effect-ui::memory::${randomId()}`;
    until(iii.on(own, onCall));
    until(iii.observe(functionId, `${own}::${iii.browserId}`, {}));
  };
  try {
    until(
      iii.addConnectionStateListener((state) => {
        if (state !== "connected") {
          missed();
        }
      })
    );
    for (const functionId of forgetOn) {
      listen(functionId, clear);
    }
    for (const functionId of outdateOn) {
      listen(functionId, () => {
        outdated(functionId);
      });
    }
    return end;
  } catch {
    end();
    return undefined;
  }
};

const count = (counts: Map<string, number>, functionId: string) => {
  counts.set(functionId, (counts.get(functionId) ?? 0) + 1);
};

export const makeMemory = (): Memory => {
  // A Set keeps the order of insertion, so adding one again makes it the last to go.
  const kept = new Set<Held>();
  const calls = new Map<string, number>();
  const ends = new Map<string, number>();
  const listeners = new Set<() => void>();
  /** Rises when everything kept may be outdated. */
  let everything = 0;
  let cleared = 0;
  let open = 0;
  /** Whether a page asked for `watch`: then nothing is kept that nobody watches. */
  let watched = false;
  let sweeper: ReturnType<typeof setInterval> | undefined;
  let unwatch: (() => void) | undefined;
  const changed = (functionId: string) => {
    count(calls, functionId);
  };
  /** Nothing is kept: no reason to look at the clock, nor, with no page open, to observe. */
  const rest = () => {
    if (kept.size > 0) {
      return;
    }
    clearInterval(sweeper);
    sweeper = undefined;
    if (open === 0) {
      unwatch?.();
      unwatch = undefined;
    }
  };
  const forget = (held: Held) => {
    kept.delete(held);
    held.drop();
    rest();
  };
  const outdate = () => {
    everything += 1;
  };
  const clear = () => {
    outdate();
    cleared += 1;
    for (const held of kept) {
      forget(held);
    }
    for (const listener of listeners) {
      listener();
    }
  };
  const sweep = () => {
    for (const held of kept) {
      if (isExpired(held)) {
        forget(held);
      }
    }
  };
  return {
    changed,
    clearings: () => cleared,
    ended: (functionId, answered) => {
      count(ends, functionId);
      if (open === 0 || !answered) {
        changed(functionId);
      }
    },
    forget,
    hold: (watch) => {
      sweep();
      open += 1;
      if (watch !== undefined) {
        watched = true;
        unwatch ??= observing(watch, clear, outdate, (functionId) => {
          if (open === 0) {
            changed(functionId);
          }
        });
      }
      return () => {
        open -= 1;
        if (open === 0 && watch !== undefined && unwatch === undefined) {
          // Nobody would say that these became another thing's.
          clear();
        }
        rest();
      };
    },
    keep: (held) => {
      if (open === 0 && watched && unwatch === undefined) {
        // It landed as the page closed: a call that makes it another thing's would go unheard.
        forget(held);
        return;
      }
      kept.delete(held);
      kept.add(held);
      sweeper ??= setInterval(sweep, SWEEP_MS);
      const [oldest] = kept;
      if (kept.size > MOST_ANSWERS && oldest !== undefined) {
        forget(oldest);
      }
    },
    onClear: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stamp: (functionIds, unheard) => {
      let stamp = everything;
      for (const functionId of functionIds) {
        stamp += calls.get(functionId) ?? 0;
      }
      for (const functionId of unheard) {
        stamp += (calls.get(functionId) ?? 0) + (ends.get(functionId) ?? 0);
      }
      return stamp;
    },
  };
};

/**
 * Each page bundles its own copy of this module, and the console hands a tab's pages one client, so
 * a memory is one script's, on one engine connection, and goes with the client.
 */
const memories = new WeakMap<ExtensionIii, Memory>();

export const memoryOf = (iii: ExtensionIii): Memory => {
  const existing = memories.get(iii);
  if (existing !== undefined) {
    return existing;
  }
  const made = makeMemory();
  memories.set(iii, made);
  return made;
};

/** One time the page is open. */
export interface Visit {
  /** In epoch milliseconds. */
  readonly began: number;
}

/** An answer, and when it was read, in epoch milliseconds. */
interface Answer<A> {
  readonly at: number;
  readonly value: A;
}

/** One read's answers, by the key that names what each depends on. */
export interface Answers<A> {
  /** The read heard that something it depends on ran. */
  readonly changed: (memory: Memory) => void;
  /** The answer under `key`, unless something it depends on ran since its read began. */
  readonly recall: (memory: Memory, key: string) => Answer<A> | undefined;
  /** The answer under `key` was refused: it goes, and so does what is being read meanwhile. */
  readonly refuse: (memory: Memory, key: string) => void;
  /** Keeps an answer whose read began at `stamp`, unless something it depends on ran since. */
  readonly remember: (
    memory: Memory,
    key: string,
    answer: Answer<A>,
    stamp: number,
    owner: Atom.Atom<unknown>
  ) => void;
  /** Rises when something the read depends on ran. */
  readonly stamp: (memory: Memory) => number;
  /** The answer under `key` is on screen, in the visit `now`, until the returned function is called. */
  readonly use: (memory: Memory, key: string, now: Visit) => () => void;
}

/** One memory's answers of one read. */
interface Shelf<A> {
  readonly kept: Map<string, Answer<A> & Held & { readonly stamp: number }>;
  readonly users: Map<string, number>;
}

/** The answers of a read that depends on `functionIds`, and on `unheard`, which it does not observe. */
export const makeAnswers = <A>(
  functionIds: readonly string[],
  unheard: readonly string[]
): Answers<A> => {
  const shelves = new WeakMap<Memory, Shelf<A>>();
  const heard = new WeakMap<Memory, number>();
  const shelfOf = (memory: Memory): Shelf<A> => {
    const shelf = shelves.get(memory) ?? { kept: new Map(), users: new Map() };
    shelves.set(memory, shelf);
    return shelf;
  };
  const stamp = (memory: Memory) =>
    memory.stamp(functionIds, unheard) + (heard.get(memory) ?? 0);
  const changed = (memory: Memory) => {
    heard.set(memory, (heard.get(memory) ?? 0) + 1);
  };
  const forget = (memory: Memory, key: string) => {
    const answer = shelfOf(memory).kept.get(key);
    if (answer !== undefined) {
      memory.forget(answer);
    }
  };
  return {
    changed,
    recall: (memory, key) => {
      const answer = shelfOf(memory).kept.get(key);
      return answer?.stamp === stamp(memory) ? answer : undefined;
    },
    refuse: (memory, key) => {
      forget(memory, key);
      changed(memory);
    },
    remember: (memory, key, answer, began, owner) => {
      if (began !== stamp(memory)) {
        forget(memory, key);
        return;
      }
      const { kept, users } = shelfOf(memory);
      const before = kept.get(key);
      const held = {
        ...answer,
        drop: () => {
          if (kept.get(key) === held) {
            kept.delete(key);
          }
        },
        inUse: () => users.has(key),
        owner,
        shownIn: before?.shownIn ?? new WeakSet<Visit>(),
        stamp: began,
        usedAt: Date.now(),
      };
      kept.set(key, held);
      // The new one first: with nothing kept in between, nobody would watch for `forgetOn` any more.
      memory.keep(held);
      if (before !== undefined) {
        memory.forget(before);
      }
    },
    stamp,
    use: (memory, key, now) => {
      const { kept, users } = shelfOf(memory);
      const before = kept.get(key);
      if (before !== undefined) {
        // A read made again gives its answer up and takes it back: the same visit still shows it.
        if (!before.shownIn.has(now) && isExpired(before)) {
          memory.forget(before);
        }
        before.shownIn.add(now);
      }
      users.set(key, (users.get(key) ?? 0) + 1);
      return () => {
        const left = (users.get(key) ?? 1) - 1;
        if (left > 0) {
          users.set(key, left);
        } else {
          users.delete(key);
        }
        const answer = kept.get(key);
        if (answer !== undefined) {
          // Looking at an earlier visit's answer does not make it younger.
          if (answer.at >= now.began) {
            answer.usedAt = Date.now();
          }
          memory.keep(answer);
        }
      };
    },
  };
};

/** The page's memory; none on a page that opts out, and outside `ConsolePage`. */
export const pageMemory = Atom.make<Memory | undefined>(undefined).pipe(
  Atom.keepAlive
);

/**
 * This visit: it begins when the page first reads anything, since every read asks for it before its
 * first answer. An answer dated before it began was read on an earlier one.
 */
export const visit = Atom.make((): Visit => ({ began: Date.now() })).pipe(
  Atom.keepAlive
);

/** How often the page's memory was cleared: what the page read before that is another thing's. */
export const clearings = Atom.make((get) => {
  const memory = get(pageMemory);
  if (memory !== undefined) {
    get.addFinalizer(
      memory.onClear(() => {
        get.setSelf(memory.clearings());
      })
    );
  }
  return memory?.clearings() ?? 0;
});

/**
 * The codes of a call that was refused: what it reads is not, or no longer, the person's to see. The
 * last two are a failure the function meant, which this page cannot read, so it may be a refusal: a
 * worker newer than the open page has reasons the page does not know.
 */
const REFUSED: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NAMESPACE_FORBIDDEN",
  "denied",
  "held",
  "redacted_failure",
  "undecodable_failure",
]);

/**
 * Whether `failure` is a call that ended without the function's answer and was not refused: too
 * slow, its worker away or crashed, or an answer that cannot be read. What was read before may
 * still be true.
 */
export const noAnswer = (failure: Error): boolean =>
  failure instanceof CallFailed && !REFUSED.has(failure.code);

/** Whether `cause` leaves what was read before standing. A crash of the page's own says nothing. */
const leavesStanding = <E>(
  cause: Cause.Cause<E>,
  unavailable: (failure: E) => boolean
): boolean =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => true,
    onSome: unavailable,
  });

/**
 * What the page itself has read, in this visit and while it was shown: under which key, and as of
 * which clearing. Anything else comes from the memory and is never this visit's.
 */
export interface Own {
  clearings: number;
  /** As of which clearing its last read ended, however it did. */
  endedIn: number;
  key: string | undefined;
  /** The read's stamp when it began: once it has risen, the answer is from before a change. */
  stamp: number;
}

/** One read, for the memory: which read's answers, and under which key. */
export interface Reading<A, E> {
  readonly answers: Answers<A>;
  readonly key: string;
  /** Whether an answer from before a change stays behind a read that got none. */
  readonly keepOutdated: boolean;
  readonly memory: Memory;
  readonly own: Own;
  /** The atom the answers belong to. */
  readonly owner: Atom.Atom<unknown>;
  /** Whether its answers are kept for the next visit. */
  readonly remember: boolean;
  readonly unavailable: (failure: E) => boolean;
  readonly visit: Visit;
}

/**
 * `read`, its answer remembered when it ends. A failure that leaves the last answer standing changes
 * nothing; any other forgets it, for this visit and the next.
 */
export const remembering = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  {
    answers,
    key,
    memory,
    own,
    owner,
    remember,
    unavailable,
    visit: now,
  }: Reading<A, E>
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const stamp = answers.stamp(memory);
    const clearingsThen = memory.clearings();
    return read.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          own.endedIn = clearingsThen;
          if (Exit.isSuccess(exit)) {
            own.key = key;
            own.clearings = clearingsThen;
            own.stamp = stamp;
            if (remember) {
              const at = Math.max(Date.now(), now.began);
              answers.remember(
                memory,
                key,
                { at, value: exit.value },
                stamp,
                owner
              );
            }
          } else if (!leavesStanding(exit.cause, unavailable)) {
            own.key = undefined;
            answers.refuse(memory, key);
          }
        })
      )
    );
  });

/**
 * `result` with the read's memory behind it. What the page read itself stays its own, `waiting` or
 * behind a failure. Where it has nothing of its own, the remembered answer is shown as `waiting`,
 * or as the failure's previous success, dated before this visit, so nobody takes it for this
 * visit's. What a refusal or a clearing took away does not come back.
 */
export const withMemory = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  {
    answers,
    key,
    keepOutdated,
    memory,
    own,
    remember,
    visit: now,
  }: Reading<A, E>
): AsyncResult.AsyncResult<A, E> => {
  const isCurrent = own.clearings === memory.clearings();
  const stands = keepOutdated || own.stamp === answers.stamp(memory);
  // Read in this visit, so never dated before it, even when the computer's clock was set back.
  const dated = ({ timestamp, value, waiting }: AsyncResult.Success<A, E>) =>
    AsyncResult.success<A, E>(value, {
      timestamp: Math.max(timestamp, now.began),
      waiting,
    });
  if (AsyncResult.isSuccess(result) && isCurrent) {
    return result.timestamp >= now.began ? result : dated(result);
  }
  const kept = remember ? answers.recall(memory, key) : undefined;
  const last = (waiting: boolean) =>
    kept === undefined
      ? Option.none<AsyncResult.Success<A, E>>()
      : Option.some(
          AsyncResult.success<A, E>(kept.value, {
            timestamp: Math.min(kept.at, now.began - 1),
            waiting,
          })
        );
  // A failure from before a clearing is another thing's too: what came with it is not shown again.
  const isOwnFailure = own.endedIn === memory.clearings();
  if (!AsyncResult.isFailure(result) || !isOwnFailure) {
    return Option.getOrElse(last(true), () => AsyncResult.initial<A, E>(true));
  }
  return AsyncResult.failure(result.cause, {
    previousSuccess:
      isCurrent && stands && own.key === key
        ? result.previousSuccess.pipe(Option.map(dated))
        : last(false),
    waiting: result.waiting,
  });
};

/** How what is shown stands: from this visit, or from before it, and whether a read is under way. */
export type Standing =
  | { readonly kind: "nothing" }
  | { readonly kind: "fresh" }
  | { readonly at: number; readonly kind: "updating" }
  | { readonly at: number; readonly kind: "not_updated" };

/**
 * How `result` stands in the visit `now`. Only `fresh` may be acted on: data from an
 * earlier visit, and data whose last read failed, says how old it is instead.
 */
export const standingOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  now: Visit
): Standing => {
  if (AsyncResult.isInitial(result)) {
    return { kind: "nothing" };
  }
  if (AsyncResult.isSuccess(result)) {
    if (result.timestamp >= now.began) {
      return { kind: "fresh" };
    }
    return {
      at: result.timestamp,
      kind: result.waiting ? "updating" : "not_updated",
    };
  }
  return Option.match(result.previousSuccess, {
    onNone: (): Standing => ({ kind: "nothing" }),
    onSome: ({ timestamp }): Standing => ({
      at: timestamp,
      kind: result.waiting ? "updating" : "not_updated",
    }),
  });
};
