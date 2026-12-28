// The second look at an account whose worker does not act as it, before connect says so. A worker acts
// as nobody for harmless reasons too: its copy got lost or could not be written, its service is away, or
// it just started and could not read a secret yet, which iii's workers try again only ten seconds
// later. So an account is found not in use only once all of this holds: its copy is where the worker
// should read it, as connect reads it back; its service took the sign-in just now; and two answers of
// the worker, more than ten seconds apart, both lack it. That then stands until an answer has it.
import { Clock, Context, Deferred, Effect, Layer, Option } from "effect";
import type { Scope } from "effect";
import { withLogger } from "evlog/effect";

import { membersOf, sameAccount, storedAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { SERVICE_WAITS } from "./check-retry.ts";
import { checkNow } from "./check.ts";
import { readByOwner } from "./contracts.ts";
import { copyState } from "./declared-active.ts";
import { syncDeclared } from "./declared-copies.ts";
import type { Handover, Taken } from "./declared-entries.ts";
import { rereadPages } from "./pages-reread.ts";
import { SharedAnswers } from "./shared-answers.ts";
import type { ActsAs } from "./shared-answers.ts";

/** An account's copy is handed over again for this at most once in this time. */
const HANDED_AGAIN_MS = 10 * 60_000;
/** Between a look's two questions: longer than a worker keeps a secret it could not read. */
const ASKED_APART = "11 seconds";
/** The accounts of one look whose service is asked at once. */
const AT_ONCE = 4;
/** An answer that lacks an account counts no longer than this: its settings may be right by now. */
const LACKS_HOLDS_MS = 3000;

/** An entry whose worker says who it acts as, with the copy it reads. */
export interface Asked {
  readonly actsAs: ActsAs;
  readonly handover: Handover;
  readonly taken: Taken;
}

/** What is known of an account's use. Times are epoch ms. */
export interface AccountUse {
  /** Second looks that asked its service since something was last found of its use. */
  asks: number;
  /** A look found that the worker does not act as it, and no answer since had it. */
  found: boolean;
  handedAt: number;
  /** What was found of it went, and the open pages were not told yet. */
  hasGone: boolean;
  /** The worker's last answer lacked it. */
  isMissing: boolean;
  lookedAt: number;
  /** When an answer last had it. */
  usedAt: number;
}

/** Lets go of what was found of an account. The next round tells the pages that are open. */
export const letGo = (use: AccountUse): void => {
  use.hasGone ||= use.found;
  use.found = false;
};

/** An account whose copy the worker should act with. */
export interface Expected {
  readonly record: AccountRecord;
  readonly use: AccountUse;
}

type Ids = Option.Option<ReadonlySet<string>>;

interface Look {
  /** What the worker says once the copies were handed over again: all that a list waits for. */
  readonly answer: Deferred.Deferred<Ids>;
  /** A list went out without that answer, so the open pages read again once it is there. */
  isLate: boolean;
}

export class InUse extends Context.Service<
  InUse,
  {
    readonly accounts: Map<string, AccountUse>;
    /** The looks going on now, by the service's id. */
    readonly looks: Map<string, Look>;
    readonly scope: Scope.Scope;
  }
>()("connect/InUse") {}

export const inUseLayer = Layer.effect(
  InUse,
  Effect.gen(function* inUse() {
    const scope = yield* Effect.scope;
    return InUse.of({ accounts: new Map(), looks: new Map(), scope });
  })
);

export const lacking = <A extends Expected>(
  expected: readonly A[],
  ids: ReadonlySet<string>
): readonly A[] =>
  expected.filter(({ record }) => !ids.has(record.identity.id));

/**
 * Whether an account may have a second look: a minute after the last one, and once looks asked its
 * service in vain, as rarely as connect makes a check again that was not answered. After such a check
 * the open pages read again, so it is no longer than that.
 */
export const isDue = ({ asks, lookedAt }: AccountUse, now: number): boolean => {
  const minutes =
    SERVICE_WAITS[Math.min(Math.max(asks, 1), SERVICE_WAITS.length) - 1] ??
    SERVICE_WAITS[0];
  return now - lookedAt >= minutes * 60_000;
};

/** Hands the copies over once more, unless each of these accounts had that a short while ago. */
const handOverAgain = Effect.fnUntraced(function* handOverAgain(
  id: string,
  missing: readonly Expected[]
) {
  const now = yield* Clock.currentTimeMillis;
  if (missing.every(({ use }) => now - use.handedAt < HANDED_AGAIN_MS)) {
    return;
  }
  for (const { use } of missing) {
    use.handedAt = now;
  }
  yield* syncDeclared().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `${id}'s declared copy was not handed over again`,
        cause
      )
    )
  );
});

/** Where the account's copy stands now, whatever handing it over came to. */
export const copyOf = Effect.fnUntraced(function* copyOf(
  { handover, taken }: Asked,
  { record }: Expected
) {
  const now = Option.getOrUndefined(yield* storedAccount(record));
  return now === undefined || !sameAccount(now, record)
    ? ("gone" as const)
    : yield* copyState(taken.entry.description, handover, now);
});

/**
 * Whether an account's service takes its sign-in now: its check is made, as Check now makes it, and
 * a yes has to be there from after that began. A check not made because it costs something leaves
 * none. A key only its owner reads is not sent for this.
 */
const takenNow = Effect.fnUntraced(function* takenNow({ record }: Expected) {
  if ((yield* membersOf(record.service)).some(readByOwner)) {
    return false;
  }
  const began = yield* Clock.currentTimeMillis;
  yield* checkNow(record);
  const after = Option.getOrUndefined(yield* storedAccount(record));
  return (
    after?.status === "connected" &&
    sameAccount(after, record) &&
    after.proved_at !== undefined &&
    Date.parse(after.proved_at) >= began
  );
});

/** Takes the look, and says whether it found an account. Its lists have what they wait for early on. */
const take = Effect.fnUntraced(function* take(
  asked: Asked,
  missing: readonly Expected[],
  look: Look
) {
  const { actsAs, taken } = asked;
  const answers = yield* SharedAnswers;
  const askWorker = Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => answers.acting(taken.owner, actsAs, now))
  );
  yield* handOverAgain(taken.id, missing);
  const suspects: Expected[] = [];
  for (const each of missing) {
    const copy = yield* copyOf(asked, each);
    if (each.use.found) {
      // Without its copy the worker can't act as it, whatever its settings: the finding goes. While
      // the store can't say, it stands.
      if (copy === "gone") {
        letGo(each.use);
      }
    } else if (copy === "held") {
      suspects.push(each);
    }
  }
  const began = yield* Clock.currentTimeMillis;
  const first: Ids =
    suspects.length > 0 || missing.some(({ use }) => use.found)
      ? yield* askWorker
      : Option.none();
  yield* Deferred.succeed(look.answer, first);
  if (look.isLate) {
    yield* rereadPages;
  }
  const still = Option.isSome(first) ? lacking(suspects, first.value) : [];
  if (still.length === 0) {
    return false;
  }
  yield* Effect.sleep(ASKED_APART);
  // The yes comes right before the last question: a service that went away meanwhile gives none. Its
  // check can renew the sign-in, so the copy is read back after it.
  const isReady = Effect.fnUntraced(function* isReady(each: Expected) {
    each.use.asks += 1;
    return (yield* takenNow(each)) && (yield* copyOf(asked, each)) === "held";
  });
  const confirmed = yield* Effect.filter(still, isReady, {
    concurrency: AT_ONCE,
  });
  const last = confirmed.length > 0 ? yield* askWorker : Option.none();
  if (Option.isNone(last)) {
    return false;
  }
  const found = lacking(confirmed, last.value).filter(
    ({ use }) => use.usedAt <= began
  );
  for (const { use } of found) {
    use.asks = 0;
    use.found = true;
  }
  return found.length > 0;
});

/**
 * Begins a look on a fiber of its own: a page that goes away, or waits no longer, cuts neither a
 * write nor a check short.
 */
const begin = Effect.fnUntraced(function* begin(
  asked: Asked,
  missing: readonly Expected[]
) {
  const { id } = asked.taken;
  const { looks, scope } = yield* InUse;
  const look: Look = {
    answer: Deferred.makeUnsafe<Ids>(),
    isLate: false,
  };
  looks.set(id, look);
  yield* take(asked, missing, look).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `connect could not look again whether ${id}'s accounts are in use`,
        cause
      ).pipe(Effect.as(false))
    ),
    Effect.onExit(() =>
      Effect.sync(() => looks.delete(id)).pipe(
        Effect.andThen(Deferred.succeed(look.answer, Option.none()))
      )
    ),
    Effect.flatMap((hasFound) => (hasFound ? rereadPages : Effect.void)),
    withLogger("connect.look-in-use"),
    Effect.interruptible,
    Effect.forkIn(scope)
  );
}, Effect.uninterruptible);

/**
 * Who the worker acts as, asked again since its last answer lacks accounts it should act as: with a
 * second look at them where one is due.
 */
export const askedAgain = Effect.fnUntraced(function* askedAgain(
  asked: Asked,
  missing: readonly Expected[]
) {
  const { actsAs, taken } = asked;
  const { looks } = yield* InUse;
  const now = yield* Clock.currentTimeMillis;
  // Only those that are due: one looked at every minute has no other's service asked as often.
  const due = missing.filter(({ use }) => isDue(use, now));
  if (!looks.has(taken.id) && due.length > 0) {
    for (const { use } of due) {
      use.lookedAt = now;
    }
    yield* begin(asked, due);
  }
  const look = looks.get(taken.id);
  if (look === undefined || (yield* Deferred.isDone(look.answer))) {
    const answers = yield* SharedAnswers;
    return yield* answers.acting(taken.owner, actsAs, now - LACKS_HOLDS_MS);
  }
  return yield* Deferred.await(look.answer).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        look.isLate = true;
      })
    )
  );
});
