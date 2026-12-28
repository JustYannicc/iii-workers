// Whether the worker a declared copy is for acts as the account the copy is of. The service taking a
// sign-in says nothing of that: the worker reads the copy by a name in its own settings, which can be
// another than the one connect writes. An entry's acts_as says where its worker tells who it acts as,
// and connect looks for the account's own id among those, never for a name. One that is missing gets a
// second look (declared-use-look.ts), and only what that found is said.
import { Clock, Effect, Option } from "effect";

import { keyOf, suiteOf } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { ListedAccount, ServiceAccountRow } from "./contracts.ts";
import { accountsFor } from "./declared-copies.ts";
import { acceptedEntries } from "./declared-entries.ts";
import { askedAgain, InUse, lacking } from "./declared-use-look.ts";
import type { AccountUse, Asked, Expected } from "./declared-use-look.ts";
import { SharedAnswers } from "./shared-answers.ts";

/** The most a list of accounts waits for all of this. */
const WITHIN = "4 seconds";

/** Unknown while the worker, or connect, cannot tell: what was said before stands. */
export type Use = "unknown" | "unused" | "used";

/** What there is to say of an account's use, and by which worker. */
export interface UseSaid {
  readonly by: string;
  /** A second look at it goes on. */
  readonly isChecking: boolean;
  /** An unused one: the worker said so again now, while its service takes the sign-in. */
  readonly isConfirmed: boolean;
  readonly use: Use;
}

type Listed = typeof ListedAccount.Type;

/** An expected account by its row, with what this look has of it so far. */
interface Row extends Expected {
  isConfirmed: boolean;
  readonly row: ServiceAccountRow;
  said: Use;
}

const askedEntries = Effect.map(acceptedEntries(), (entries) =>
  entries.flatMap((taken): readonly Asked[] => {
    const { entry, handover } = taken;
    return entry.acts_as === undefined || handover === undefined
      ? []
      : [{ actsAs: entry.acts_as, handover, taken }];
  })
);

/** The accounts an entry's copies are for, each with what is known of its use. */
const expectedOf = Effect.fnUntraced(function* expectedOf({
  handover,
  taken,
}: Asked) {
  const { accounts } = yield* InUse;
  const { description: service } = taken.entry;
  return (yield* accountsFor(service, handover)).map((record): Expected => {
    // Tells it from any other account, one that had its name before included.
    const key = `${service.id} ${record.account_id ?? keyOf(record.service, record.account)}`;
    const use: AccountUse = accounts.get(key) ?? {
      found: false,
      handedAt: -Infinity,
      lookedAt: -Infinity,
      usedAt: -Infinity,
    };
    accounts.set(key, use);
    return { record, use };
  });
});

/**
 * Whether an account is looked for: one whose row says that it works, or that was found not in use
 * and whose service does not answer now. What else its row says comes first.
 */
const isLookedFor = ({ row, use }: Row): boolean =>
  row.status === "connected" &&
  (row.proof === "proved" || (row.proof === "unreachable" && use.found)) &&
  row.site_blocked !== true &&
  row.identity_unknown !== true;

/** Notes what an answer says of each account: of one it lacks, only what was found of it. */
const note = (
  rows: readonly Row[],
  ids: ReadonlySet<string>,
  now: number
): void => {
  for (const each of rows) {
    const { record, row, use } = each;
    if (ids.has(record.identity.id)) {
      use.found = false;
      use.usedAt = now;
      each.said = "used";
      each.isConfirmed = false;
    } else {
      each.said = use.found ? "unused" : "unknown";
      each.isConfirmed = use.found && row.proof === "proved";
    }
  }
};

/**
 * Asks who the worker acts as. What the first answer says is noted at once, for a list that does not
 * wait for what a second look asks.
 */
const lookAt = Effect.fnUntraced(function* lookAt(
  asked: Asked,
  rows: readonly Row[]
) {
  const answers = yield* SharedAnswers;
  const first = yield* answers.acting(asked.taken.owner, asked.actsAs);
  if (Option.isNone(first)) {
    return;
  }
  note(rows, first.value, yield* Clock.currentTimeMillis);
  const missing = lacking(rows, first.value);
  if (missing.length === 0) {
    return;
  }
  const again = yield* askedAgain(asked, missing);
  if (Option.isSome(again)) {
    note(rows, again.value, yield* Clock.currentTimeMillis);
  }
});

/** The listed accounts of an entry's copies, with what their worker says of each. */
const useOf = Effect.fnUntraced(function* useOf(
  asked: Asked,
  listed: readonly Listed[]
) {
  const { description: service, owner } = asked.taken.entry;
  const suite = suiteOf(service);
  const expected = new Map(
    (yield* expectedOf(asked)).map((each) => [each.record.account, each])
  );
  const rows = listed.flatMap((row): readonly Row[] => {
    const each = expected.get(row.account);
    return isServiceAccount(row) &&
      row.service === suite &&
      each !== undefined &&
      row.services.includes(service.id)
      ? [{ ...each, isConfirmed: false, row, said: "unknown" }]
      : [];
  });
  const wanted = rows.filter(isLookedFor);
  for (const each of wanted) {
    // What was found stands while the worker says nothing.
    each.said = each.use.found ? "unused" : "unknown";
  }
  if (wanted.length > 0) {
    yield* lookAt(asked, wanted).pipe(
      Effect.timeoutOption(WITHIN),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          `connect could not look whether ${service.id}'s accounts are in use`,
          cause
        )
      )
    );
  }
  const look = (yield* InUse).looks.get(asked.taken.id);
  return rows.map(({ isConfirmed, row, said, use }) => ({
    key: keyOf(row.service, row.account),
    said: {
      by: owner,
      isChecking: said === "unknown" && look?.of.has(use) === true,
      isConfirmed,
      use: said,
    } satisfies UseSaid,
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
  const uses = new Map<string, UseSaid>();
  for (const { key, said } of found.flat()) {
    const before = uses.get(key);
    // Of several services of one sign-in, the one that is not in use is what there is to say.
    if (
      before === undefined ||
      WORST.indexOf(said.use) > WORST.indexOf(before.use)
    ) {
      uses.set(key, said);
    }
  }
  return uses;
});

/** The person asked about an account of this suite: its worker is asked anew, with a second look. */
export const askUseAnew = Effect.fnUntraced(function* askUseAnew(
  suite: string
) {
  const answers = yield* SharedAnswers;
  for (const asked of yield* askedEntries) {
    if (suiteOf(asked.taken.entry.description) === suite) {
      yield* answers.forgetActing(asked.actsAs);
      for (const { use } of yield* expectedOf(asked)) {
        use.lookedAt = -Infinity;
      }
    }
  }
});

/**
 * Asks the workers of accounts found not in use whether they act as them by now, and answers whether
 * one does: an open page shows an error until it is told. No service is asked, and nobody while no
 * account is found so.
 */
export const usedAgain = Effect.gen(function* usedAgain() {
  const answers = yield* SharedAnswers;
  let isAny = false;
  for (const asked of yield* askedEntries) {
    const found = (yield* expectedOf(asked)).filter(
      ({ record, use }) => use.found && record.status === "connected"
    );
    if (found.length > 0) {
      const now = yield* Clock.currentTimeMillis;
      const ids = yield* answers.acting(asked.taken.owner, asked.actsAs, now);
      for (const { record, use } of found) {
        if (Option.exists(ids, (all) => all.has(record.identity.id))) {
          use.found = false;
          use.usedAt = now;
          isAny = true;
        }
      }
    }
  }
  return isAny;
});
