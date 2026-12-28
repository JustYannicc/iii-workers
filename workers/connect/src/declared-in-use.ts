// Whether the worker a declared copy is for acts as the account the copy is of. The service taking a
// sign-in says nothing of that: the worker reads the copy by a name in its own settings, which can be
// another than the one connect writes. An entry's acts_as says where its worker tells who it acts as,
// and connect looks for the account's own id among those, never for a name.
//
// A worker acts as nobody too while the service is away. So an account that is not among them gets a
// second look: its copy is handed over once more, which mends one that got lost, the service is asked
// whether it takes the sign-in now, by the check any account has, and after its yes the worker is
// asked again. Only what that look found is said, and it stands until the worker acts as the account.
// Whatever keeps the worker or the service from answering leaves the account as it is.
import { Clock, Context, Deferred, Effect, Layer, Option } from "effect";
import type { Scope } from "effect";

import {
  keyOf,
  membersOf,
  sameAccount,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { checkNow } from "./check.ts";
import { isServiceAccount, readByOwner } from "./contracts.ts";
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
/**
 * An account gets a second look at most once in this time. No longer, since connect's own next try of
 * a check its service did not answer can be this soon (SERVICE_WAITS), and the open pages read again
 * after it.
 */
const LOOKED_AGAIN_MS = 60_000;
/** The accounts of one look whose service is asked at once. */
const AT_ONCE = 4;
/** An answer that lacks an account counts no longer than this: its settings may be right by now. */
const LACKS_HOLDS_MS = 3000;

/** Unknown while the worker, or connect, cannot tell: what was said before stands. */
export type Use = "unknown" | "unused" | "used";

/** By the account's name. */
type Uses = Map<string, Use>;
type Listed = typeof ListedAccount.Type;
type Ids = Option.Option<ReadonlySet<string>>;

/** One second look, and what the worker said then. */
interface SecondLook {
  readonly answer: Deferred.Deferred<Ids>;
  /** A list went out without it, so the open pages read again once it is there. */
  isLate: boolean;
}

export class InUse extends Context.Service<
  InUse,
  {
    /** The accounts a second look found not in use, until their worker acts as them. */
    readonly found: Set<string>;
    /** When each account's copy was last handed over again (epoch ms). */
    readonly handed: Map<string, number>;
    /** When each account may have its next second look (epoch ms). */
    readonly next: Map<string, number>;
    /** Those going on now, by the service's id. */
    readonly looks: Map<string, SecondLook>;
    readonly scope: Scope.Scope;
  }
>()("connect/InUse") {}

export const inUseLayer = Layer.effect(
  InUse,
  Effect.gen(function* inUse() {
    const scope = yield* Effect.scope;
    return InUse.of({
      found: new Set(),
      handed: new Map(),
      looks: new Map(),
      next: new Map(),
      scope,
    });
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
  /** Tells it from any other account, one that had its name before included. */
  readonly key: string;
  readonly record: AccountRecord;
  readonly row: ServiceAccountRow;
}

/**
 * Whether an account is looked for: one whose row says that it works, or that was found not in use
 * and whose service does not answer now. What else its row says comes first.
 */
const isLookedFor = (
  { key, row }: Expected,
  found: ReadonlySet<string>
): boolean =>
  row.status === "connected" &&
  (row.proof === "proved" || (row.proof === "unreachable" && found.has(key))) &&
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

const lacking = (expected: readonly Expected[], ids: ReadonlySet<string>) =>
  expected.filter(({ record }) => !ids.has(record.identity.id));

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

/** Hands the copies over once more, unless each of these accounts had that a short while ago. */
const handOverAgain = Effect.fnUntraced(function* handOverAgain(
  id: string,
  missing: readonly Expected[],
  now: number
) {
  const { handed } = yield* InUse;
  const isDue = missing.some(
    ({ key }) => now - (handed.get(key) ?? -Infinity) >= HANDED_AGAIN_MS
  );
  if (!isDue) {
    return;
  }
  for (const { key } of missing) {
    handed.set(key, now);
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

/**
 * What the worker says once the copies were handed over again and the service took each sign-in.
 * What was found before needs no new yes, so a service is not asked for as long as settings are wrong.
 */
const secondLook = Effect.fnUntraced(function* secondLook(
  { actsAs, taken }: Asked,
  missing: readonly Expected[],
  began: number
) {
  const { found } = yield* InUse;
  yield* handOverAgain(taken.id, missing, began);
  const known = missing.filter(({ key }) => found.has(key));
  const confirmed = yield* Effect.filter(
    missing.filter(({ key }) => !found.has(key)),
    takenNow,
    { concurrency: AT_ONCE }
  );
  if (known.length + confirmed.length === 0) {
    return Option.none();
  }
  const answers = yield* SharedAnswers;
  const ids = yield* answers.acting(
    taken.owner,
    actsAs,
    yield* Clock.currentTimeMillis
  );
  if (Option.isSome(ids)) {
    for (const { key } of lacking(confirmed, ids.value)) {
      found.add(key);
    }
  }
  return ids;
});

/**
 * Takes the second look on a fiber of its own: a page that goes away, or waits no longer, cuts
 * neither a write nor a check short.
 */
const startAgain = Effect.fnUntraced(function* startAgain(
  asked: Asked,
  missing: readonly Expected[],
  look: SecondLook,
  began: number
) {
  const { id } = asked.taken;
  const { looks, scope } = yield* InUse;
  yield* secondLook(asked, missing, began).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `connect could not look again whether ${id}'s accounts are in use`,
        cause
      ).pipe(Effect.as<Ids>(Option.none()))
    ),
    Effect.onExit(() => Effect.sync(() => looks.delete(id))),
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
  const { looks, next } = yield* InUse;
  const now = yield* Clock.currentTimeMillis;
  let look = looks.get(taken.id);
  if (look === undefined) {
    if (missing.every(({ key }) => now < (next.get(key) ?? now))) {
      const answers = yield* SharedAnswers;
      return yield* answers.acting(taken.owner, actsAs, now - LACKS_HOLDS_MS);
    }
    for (const { key } of missing) {
      next.set(key, now + LOOKED_AGAIN_MS);
    }
    look = { answer: Deferred.makeUnsafe<Ids>(), isLate: false };
    looks.set(taken.id, look);
    yield* startAgain(asked, missing, look, now);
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

/** Notes what an answer says of each account: of one that is missing, only what was found of it. */
const note = (
  said: Uses,
  found: Set<string>,
  { expected, missing }: Record<"expected" | "missing", readonly Expected[]>,
  ids: ReadonlySet<string>
) => {
  said.clear();
  for (const { key, record, row } of expected) {
    if (ids.has(record.identity.id)) {
      found.delete(key);
      said.set(row.account, "used");
    }
  }
  for (const { key, row } of lacking(missing, ids)) {
    if (found.has(key)) {
      said.set(row.account, "unused");
    }
  }
};

/**
 * Fills in which of these accounts the worker acts as; one nothing can be said of is left out. What
 * the first answer says is there at once, for a list that does not wait for a second look.
 */
const lookAt = Effect.fnUntraced(function* lookAt(
  asked: Asked,
  expected: readonly Expected[],
  said: Uses
) {
  if (expected.length === 0) {
    return;
  }
  const { found } = yield* InUse;
  // What was found stands while the worker says nothing.
  note(said, found, { expected, missing: expected }, new Set());
  const answers = yield* SharedAnswers;
  const first = yield* answers.acting(asked.taken.owner, asked.actsAs);
  if (Option.isNone(first)) {
    return;
  }
  const missing = yield* Effect.filter(lacking(expected, first.value), (each) =>
    mayBeThere(asked, each)
  );
  note(said, found, { expected, missing }, first.value);
  if (missing.length === 0) {
    return;
  }
  const again = yield* askedAgain(asked, missing);
  if (Option.isSome(again)) {
    note(said, found, { expected, missing }, again.value);
  }
});

/** The accounts of an entry's copies, with what their worker says of each. */
const useOf = Effect.fnUntraced(function* useOf(
  asked: Asked,
  rows: readonly Listed[]
) {
  const { description: service } = asked.taken.entry;
  const { found } = yield* InUse;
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
      ? [
          {
            key: `${service.id} ${record.account_id ?? keyOf(suite, record.account)}`,
            record,
            row,
          },
        ]
      : [];
  });
  const said: Uses = new Map();
  yield* lookAt(
    asked,
    theirs.filter((each) => isLookedFor(each, found)),
    said
  ).pipe(
    Effect.timeoutOption(WITHIN),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `connect could not look whether ${service.id}'s accounts are in use`,
        cause
      )
    )
  );
  return theirs.map(({ row }) => ({
    by: asked.taken.owner,
    key: keyOf(row.service, row.account),
    use: said.get(row.account) ?? "unknown",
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
