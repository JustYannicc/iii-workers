// What connect's lists say of other workers without waiting for them. A list tells the page at once
// what a worker last answered, and the worker is asked behind it: one question for every page there is.
// Here alone is decided whether an answer still counts:
//
// - known: it counts for as long as connect's scheduled round may take to bring the next one. An error
//   stands until a better answer is there.
// - void: what the answer rests on changed (another sign-in, another default account), or its worker
//   connected again. Then, as before the first answer, there is none, and the row says Checking. What
//   is held of a question is not changed then: another is put in its place, so an answer still on its
//   way for the one before changes nothing.
//
// Once an answer is there, the open pages are told to read again only if a list would now say something
// else than the last one did. That read asks no worker again, so it leads to no further question.
import { Clock, Context, Deferred, Effect, Layer, Option } from "effect";
import type { Scope } from "effect";
import { withLogger } from "evlog/effect";
import type { IIIWorker } from "iii-effect";

import { ROUND_MINUTES } from "./check-retry.ts";
import { SharedAnswers, YES_HOLDS_MS } from "./shared-answers.ts";
import type { Worked } from "./shared-answers.ts";

/** One round to the next, whose answer may be one that was still held then. */
export const KNOWN_MS = ROUND_MINUTES * 60_000 + YES_HOLDS_MS;
/** By then the pages that were told have read again: the page's own limit for a read (READ_TIMEOUT). */
const READ_BY_THEN_MS = 20_000;

const NOT_SAID: Worked = { answered: false, tag: Option.none(), works: false };

/** A question to one worker, as a list asks it. */
export interface Question<A, R> {
  /** Asks it: only an answer asked for later than `after` (epoch ms) counts. It does not fail. */
  readonly ask: (after: number) => Effect.Effect<A, never, R>;
  /** What its answer rests on, beside the worker: another one makes it void. */
  readonly basis: string;
  readonly key: string;
  /** Has the open pages read the list again. */
  readonly tell: Effect.Effect<void, never, IIIWorker>;
  readonly worker: string;
  /** What a list says with what is known; none while nothing is. */
  readonly words: (known: Option.Option<A>) => string;
}

/** What is held of a question. */
interface Held<A, N> {
  /** When what is known was asked (epoch ms). */
  at: number;
  readonly basis: string;
  known: Option.Option<A>;
  /** The question as a list last asked it, when (epoch ms), and what a list would have said last. */
  told:
    | { readonly at: number; readonly question: Question<A, N>; said: string }
    | undefined;
  running: Deferred.Deferred<A> | undefined;
  /** Only an answer asked for later counts (epoch ms). */
  readonly since: number;
  readonly worker: string;
}

interface Pages {
  /** Until then a read may be one that connect itself asked for (epoch ms). */
  readUntil: number;
}

/** The last answers of one kind. `N` is what its questions need at most. */
const lastOf = <A, N>(
  pages: Pages,
  scope: Scope.Scope,
  /** Whether an answer is an error, and whether it is none at all: the worker did not say. */
  { isError, isNone }: Record<"isError" | "isNone", (answer: A) => boolean>
) => {
  const all = new Map<string, Held<A, N>>();

  const knownOf = ({ at, known }: Held<A, N>, now: number) =>
    known.pipe(
      Option.filter((answer) => isError(answer) || now - at < KNOWN_MS)
    );

  /** Whether a page that has it may be open: one reads its lists again with every round of checks. */
  const isRead = ({ told }: Held<A, N>, now: number) =>
    told !== undefined && now - told.at < KNOWN_MS;

  /** Holds something else of a question from now on. */
  const hold = (
    key: string,
    given: Pick<Held<A, N>, "basis" | "since" | "worker"> & Partial<Held<A, N>>
  ) => {
    const held: Held<A, N> = {
      at: -Infinity,
      known: Option.none(),
      told: undefined,
      ...given,
      running: undefined,
    };
    all.set(key, held);
    return held;
  };

  /** What is held of a question: something else once it rests on something else. */
  const heldFor = <R>({ basis, key, worker }: Question<A, R>, now: number) => {
    const before = all.get(key);
    return before?.basis === basis
      ? before
      : hold(key, {
          basis,
          since: before === undefined ? -Infinity : now,
          told: before?.told,
          worker,
        });
  };

  /** Tells the pages if a list would now say something else; of `news`, also where none said anything yet. */
  const changed = Effect.fnUntraced(function* changed(
    key: string,
    news?: Effect.Effect<void, never, IIIWorker>
  ) {
    const held = all.get(key);
    const now = yield* Clock.currentTimeMillis;
    const told = held?.told;
    let tell = news;
    if (held !== undefined && told !== undefined) {
      const said = told.question.words(knownOf(held, now));
      tell = said === told.said ? undefined : told.question.tell;
      told.said = said;
    }
    if (tell !== undefined) {
      pages.readUntil = now + READ_BY_THEN_MS;
      yield* tell;
    }
  });

  /** Asks on a fiber of its own: a page that goes away cuts no question short. */
  const begin = Effect.fnUntraced(function* begin<R>(
    { ask, key }: Question<A, R>,
    held: Held<A, N>
  ) {
    const answered = Deferred.makeUnsafe<A>();
    held.running = answered;
    const now = yield* Clock.currentTimeMillis;
    yield* ask(held.since).pipe(
      Effect.tap((answer) =>
        Effect.sync(() => {
          held.at = now;
          // A worker that says nothing takes no error back.
          if (!(isNone(answer) && Option.exists(held.known, isError))) {
            held.known = Option.some(answer);
          }
        })
      ),
      Effect.onExit(() =>
        Effect.sync(() => {
          held.running = undefined;
        })
      ),
      Deferred.into(answered),
      Effect.andThen(
        Effect.suspend(() =>
          all.get(key) === held ? changed(key) : Effect.void
        )
      ),
      withLogger("connect.ask-behind"),
      Effect.interruptible,
      Effect.forkIn(scope)
    );
    return answered;
  }, Effect.uninterruptible);

  /** For whoever needs the answer itself: waits for it. */
  const wait = Effect.fnUntraced(function* wait<R>(question: Question<A, R>) {
    const held = heldFor(question, yield* Clock.currentTimeMillis);
    return yield* Deferred.await(
      held.running ?? (yield* begin(question, held))
    );
  });

  return {
    /** For the person, who asked for a check: waits for an answer asked for now. */
    anew: Effect.fnUntraced(function* anew<R>(question: Question<A, R>) {
      const since = yield* Clock.currentTimeMillis;
      // Until then the other pages are told what was known.
      hold(question.key, { ...heldFor(question, since), since });
      return yield* wait(question);
    }),
    changed,
    /**
     * Asks again, while a page is open, whatever is not known to be well: it shows what it was told
     * until it is told otherwise. What nobody asked about for as long is let go of.
     */
    follow: Effect.gen(function* follow() {
      const now = yield* Clock.currentTimeMillis;
      for (const [key, held] of all) {
        const { at, known, running, since, told } = held;
        if (told !== undefined && isRead(held, now)) {
          const isWell = Option.exists(
            known,
            (answer) => !(isError(answer) || isNone(answer))
          );
          if (running === undefined && !isWell) {
            yield* begin(told.question, held);
          }
        } else if (now - Math.max(at, since) >= KNOWN_MS) {
          all.delete(key);
        }
      }
    }),
    /** These workers connected again: whatever they said before is void. */
    forgetOf: (workers: ReadonlySet<string>, now: number) => {
      for (const [key, { basis, told, worker }] of all) {
        if (workers.has(worker)) {
          hold(key, { basis, since: now, told, worker });
        }
      }
    },
    /** Whether a page that has what a list said of it may be open. */
    isRead: (key: string, now: number) => {
      const held = all.get(key);
      return held !== undefined && isRead(held, now);
    },
    /** Whether a question is on its way. */
    isAsking: () =>
      [...all.values()].some(({ running }) => running !== undefined),
    /** For a list: what is known now, and the worker asked behind it. None while nothing is. */
    last: Effect.fnUntraced(function* last<R extends N>(
      question: Question<A, R>
    ) {
      const now = yield* Clock.currentTimeMillis;
      const held = heldFor(question, now);
      const known = knownOf(held, now);
      held.told = { at: now, question, said: question.words(known) };
      if (
        held.running === undefined &&
        (Option.isNone(known) || now >= pages.readUntil)
      ) {
        yield* begin(question, held);
      }
      return known;
    }),
    wait,
  };
};

type ReadNeeds = IIIWorker | SharedAnswers;

/** Whether a worker's own read succeeds, as a list tells it: `list` tells it from another's. */
export const readOf = (
  { read, worker }: { readonly read: string; readonly worker: string },
  list: string,
  {
    tell,
    words,
  }: Pick<Question<Worked, never>, "tell"> & {
    readonly words: (known: Worked) => string;
  }
): Question<Worked, ReadNeeds> => ({
  ask: (after) =>
    SharedAnswers.pipe(
      Effect.flatMap((answers) => answers.works(worker, read, after)),
      Effect.map(Option.getOrElse(() => NOT_SAID))
    ),
  basis: "",
  key: `${list} ${read}`,
  tell,
  words: Option.match({ onNone: () => "", onSome: words }),
  worker,
});

type Last<A, N> = ReturnType<typeof lastOf<A, N>>;

export class LastAnswers extends Context.Service<
  LastAnswers,
  {
    /** Whether a worker's own read succeeds. */
    readonly reads: Last<Worked, ReadNeeds>;
    /** What stood in the way may be gone: the next read asks again, also one connect asked for. */
    readonly stir: Effect.Effect<void>;
    /** Whether a worker said who it acts as. What it said is with each account (declared-use.ts). */
    readonly uses: Last<boolean, unknown>;
  }
>()("connect/LastAnswers") {}

export const lastAnswersLayer = Layer.effect(
  LastAnswers,
  Effect.gen(function* lastAnswers() {
    const scope = yield* Effect.scope;
    const pages: Pages = { readUntil: -Infinity };
    const reads = lastOf<Worked, ReadNeeds>(pages, scope, {
      isError: (answer) => !answer.works && answer.answered,
      isNone: (answer) => !answer.works && !answer.answered,
    });
    const uses = lastOf<boolean, unknown>(pages, scope, {
      // An account found not in use says so itself, however old the answer.
      isError: () => false,
      isNone: (hasSaid) => !hasSaid,
    });
    return LastAnswers.of({
      reads,
      stir: Effect.sync(() => {
        pages.readUntil = -Infinity;
      }),
      uses,
    });
  })
);
