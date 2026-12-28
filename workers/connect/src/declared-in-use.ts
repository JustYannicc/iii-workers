// Whether the worker a declared copy is for acts as the account the copy is of. The service taking a
// sign-in says nothing of that: the worker reads the copy by a name in its own settings, which can be
// another than the one connect writes. An entry's acts_as says where its worker tells who it acts as,
// and connect looks for the account's own id among those, never for a name.
//
// An account that is not among them gets its copy handed over once more, which mends a copy that got
// lost, and the worker is asked again. Whatever keeps the worker from answering leaves the account as
// it is: connect says that one is not used only when the worker said whom it acts as.
import { Clock, Context, Deferred, Effect, Layer, Option } from "effect";
import type { Scope } from "effect";

import { keyOf, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { ListedAccount, ServiceAccountRow } from "./contracts.ts";
import {
  accountsFor,
  keptAccess,
  keptElsewhere,
  syncDeclared,
} from "./declared-copies.ts";
import { nameFor } from "./declared-copy-records.ts";
import { acceptedEntries, perAccountCopy } from "./declared-entries.ts";
import type { Handover, Taken } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
import { deliveryKey } from "./delivery-rules.ts";
import { rereadPages } from "./pages-reread.ts";
import { SharedAnswers } from "./shared-answers.ts";
import type { ActsAs } from "./shared-answers.ts";

/** The most a list of accounts waits for all of this. */
const WITHIN = "4 seconds";
/** An account's copy is handed over again for this at most once in this time. */
const HANDED_AGAIN_MS = 10 * 60_000;
/** An answer that lacks an account counts no longer than this: its settings may be right by now. */
const LACKS_HOLDS_MS = 3000;

/** Unknown while the worker, or connect, cannot tell: what was said before stands. */
export type Use = "unknown" | "unused" | "used";

/** By the account's name. */
type Uses = Map<string, Use>;
type Listed = typeof ListedAccount.Type;
type Ids = Option.Option<ReadonlySet<string>>;

/** One copy handed over once more, and what the worker said then. */
interface SecondLook {
  readonly answer: Deferred.Deferred<Ids>;
  /** A list went out without it, so the open pages read again once it is there. */
  isLate: boolean;
}

export class InUse extends Context.Service<
  InUse,
  {
    /** When each account's copy was last handed over again (epoch ms). */
    readonly handed: Map<string, number>;
    /** Those going on now, by the service's id. */
    readonly looks: Map<string, SecondLook>;
    readonly scope: Scope.Scope;
  }
>()("connect/InUse") {}

export const inUseLayer = Layer.effect(
  InUse,
  Effect.gen(function* inUse() {
    const scope = yield* Effect.scope;
    return InUse.of({ handed: new Map(), looks: new Map(), scope });
  })
);

/** An entry whose worker says who it acts as, with the copy it reads. */
interface Asked {
  readonly actsAs: ActsAs;
  readonly handover: Handover;
  readonly taken: Taken;
}

const askedEntries = Effect.map(acceptedEntries(), (entries) =>
  entries.flatMap((taken): readonly Asked[] => {
    const { entry, handover } = taken;
    return entry.acts_as === undefined || handover === undefined
      ? []
      : [{ actsAs: entry.acts_as, handover, taken }];
  })
);

/** An account whose copy the worker should act with, by its row and its record. */
interface Expected {
  readonly record: AccountRecord;
  readonly row: ServiceAccountRow;
}

/**
 * Whether a row says that the account works: only then does this say more. One whose service does not
 * answer now has a worker that cannot say who it is either.
 */
const saysItWorks = (row: ServiceAccountRow): boolean =>
  row.status === "connected" &&
  row.proof === "proved" &&
  row.site_blocked !== true &&
  row.identity_unknown !== true;

/**
 * Whether the account's copy may be where its entry puts it: not one that waits for the person's
 * Allow or a sign-in on the page, nor one a key somebody else keeps there is in the way of. Its row
 * says that already.
 */
const mayBeThere = Effect.fnUntraced(function* mayBeThere(
  { handover, taken }: Asked,
  { record }: Expected
) {
  const service = taken.entry.description;
  const permission = yield* permissionFor(service, handover, record).pipe(
    Effect.catchTag("ServiceUnavailable", () => Effect.void)
  );
  if (permission === undefined) {
    return false;
  }
  const perAccount = perAccountCopy(handover);
  const name = nameFor(handover, record.account);
  if (!perAccount && (yield* keptAccess(name)) === "forbidden") {
    return false;
  }
  const isInTheWay = yield* keptElsewhere(
    deliveryKey(service.id, record.account, perAccount),
    name
  ).pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
  return !isInTheWay;
});

/**
 * Hands the copies over once more and asks the worker again, on a fiber of its own: a page that goes
 * away, or waits no longer, cuts no write short.
 */
const startAgain = Effect.fnUntraced(function* startAgain(
  { actsAs, taken }: Asked,
  look: SecondLook
) {
  const { looks, scope } = yield* InUse;
  const answers = yield* SharedAnswers;
  yield* syncDeclared().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `${taken.id}'s declared copy was not handed over again`,
        cause
      )
    ),
    Effect.andThen(Clock.currentTimeMillis),
    Effect.flatMap((handed) => answers.acting(taken.owner, actsAs, handed)),
    Effect.onExit(() => Effect.sync(() => looks.delete(taken.id))),
    Deferred.into(look.answer),
    Effect.andThen(
      Effect.suspend(() => (look.isLate ? rereadPages : Effect.void))
    ),
    Effect.forkIn(scope)
  );
});

/** Who the worker acts as, asked again since its last answer lacks an account it should act as. */
const askedAgain = Effect.fnUntraced(function* askedAgain(
  asked: Asked,
  missing: readonly Expected[]
) {
  const { actsAs, taken } = asked;
  const { handed, looks } = yield* InUse;
  const now = yield* Clock.currentTimeMillis;
  let look = looks.get(taken.id);
  if (look === undefined) {
    const keys = missing.map(
      ({ record }) =>
        `${taken.id} ${record.account_id ?? keyOf(record.service, record.account)}`
    );
    const isDue = keys.some((key) => {
      const last = handed.get(key);
      return last === undefined || now - last >= HANDED_AGAIN_MS;
    });
    if (!isDue) {
      const answers = yield* SharedAnswers;
      return yield* answers.acting(taken.owner, actsAs, now - LACKS_HOLDS_MS);
    }
    for (const key of keys) {
      handed.set(key, now);
    }
    look = { answer: Deferred.makeUnsafe<Ids>(), isLate: false };
    looks.set(taken.id, look);
    yield* startAgain(asked, look);
  }
  const waited = look;
  return yield* Deferred.await(waited.answer).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        waited.isLate = true;
      })
    )
  );
});

const lacking = (expected: readonly Expected[], ids: ReadonlySet<string>) =>
  expected.filter(({ record }) => !ids.has(record.identity.id));

/** Which of these accounts the worker acts as; an account it says nothing of is left out. */
const lookAt = Effect.fnUntraced(function* lookAt(
  asked: Asked,
  expected: readonly Expected[]
) {
  const { actsAs, taken } = asked;
  const said: Uses = new Map();
  if (expected.length === 0) {
    return said;
  }
  const first = yield* (yield* SharedAnswers).acting(taken.owner, actsAs);
  if (Option.isNone(first)) {
    return said;
  }
  const missing = yield* Effect.filter(lacking(expected, first.value), (each) =>
    mayBeThere(asked, each)
  );
  const last = missing.length === 0 ? first : yield* askedAgain(asked, missing);
  if (Option.isNone(last)) {
    return said;
  }
  for (const { record, row } of expected) {
    if (last.value.has(record.identity.id)) {
      said.set(row.account, "used");
    }
  }
  for (const { row } of lacking(missing, last.value)) {
    said.set(row.account, "unused");
  }
  return said;
});

/** The accounts of an entry's copies, with what their worker says of each. */
const useOf = Effect.fnUntraced(function* useOf(
  asked: Asked,
  rows: readonly Listed[]
) {
  const { description: service } = asked.taken.entry;
  const suite = suiteOf(service);
  const records = new Map(
    (yield* accountsFor(service, asked.handover)).map((record) => [
      record.account,
      record,
    ])
  );
  const theirs = rows.flatMap((row): readonly Expected[] => {
    const record = records.get(row.account);
    return isServiceAccount(row) &&
      row.service === suite &&
      record !== undefined &&
      row.services.includes(service.id)
      ? [{ record, row }]
      : [];
  });
  const said = yield* lookAt(
    asked,
    theirs.filter(({ row }) => saysItWorks(row))
  ).pipe(
    Effect.timeoutOption(WITHIN),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `connect could not look whether ${service.id}'s accounts are in use`,
        cause
      ).pipe(Effect.as(Option.none<Uses>()))
    )
  );
  return theirs.map(({ row }) => ({
    by: asked.taken.owner,
    key: keyOf(row.service, row.account),
    use: said.pipe(
      Option.flatMapNullishOr((uses) => uses.get(row.account)),
      Option.getOrElse((): Use => "unknown")
    ),
  }));
});

const WORST: readonly Use[] = ["used", "unknown", "unused"];

/**
 * Of each listed account that a worker should act as, by keyOf: whether it does, and which worker.
 * An account no entry's acts_as is for is not among them. It takes at most four seconds.
 */
export const usesOf = Effect.fn("connect.usesOf")(function* usesOf(
  rows: readonly Listed[]
) {
  const found = yield* Effect.forEach(
    yield* askedEntries,
    (asked) => useOf(asked, rows),
    { concurrency: "unbounded" }
  );
  const uses = new Map<string, { readonly by: string; readonly use: Use }>();
  for (const { by, key, use } of found.flat()) {
    const before = uses.get(key);
    // Of several services of one sign-in, the one that is not in use is what there is to say.
    if (
      before === undefined ||
      WORST.indexOf(use) > WORST.indexOf(before.use)
    ) {
      uses.set(key, { by, use });
    }
  }
  return uses;
});

/** The person asked about an account of this suite: its worker is asked anew too. */
export const askUseAnew = Effect.fnUntraced(function* askUseAnew(
  suite: string
) {
  const answers = yield* SharedAnswers;
  for (const { actsAs, taken } of yield* askedEntries) {
    if (suiteOf(taken.entry.description) === suite) {
      yield* answers.forgetActing(actsAs);
    }
  }
});
