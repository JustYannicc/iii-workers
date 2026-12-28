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
import {
  askedAgain,
  copyOf,
  InUse,
  isDue,
  lacking,
  letGo,
} from "./declared-use-look.ts";
import type { AccountUse, Asked, Expected } from "./declared-use-look.ts";
import { SharedAnswers } from "./shared-answers.ts";
import { accountsIncludingSteps } from "./steps-accounts.ts";

/** The most a list of accounts waits for all of this. */
const WITHIN = "4 seconds";

/** Unknown while the worker, or connect, cannot tell: what was said before stands. */
export type Use = "unknown" | "unused" | "used";

/** What there is to say of an account's use, and by which worker. */
export interface UseSaid {
  readonly by: string;
  /** The worker's last answer lacked it, and nothing was found of that so far. */
  readonly isChecking: boolean;
  /** An unused one: the worker said so again now, while its service takes the sign-in. */
  readonly isConfirmed: boolean;
  /** The service whose copy that worker reads. */
  readonly service: string;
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

/**
 * The accounts an entry's copies are for, each with what is known of its use. What was known of any
 * other, such as the default before, is forgotten: it says nothing of the copy it may have later.
 */
const expectedOf = Effect.fnUntraced(function* expectedOf({
  handover,
  taken,
}: Asked) {
  const { accounts } = yield* InUse;
  const { description: service } = taken.entry;
  const expected = new Map<string, Expected>();
  for (const record of yield* accountsFor(service, handover)) {
    // Tells it from any other account, one that had its name before included.
    const key = `${service.id} ${record.account_id ?? keyOf(record.service, record.account)}`;
    const use: AccountUse = accounts.get(key) ?? {
      asks: 0,
      found: false,
      handedAt: -Infinity,
      hasGone: false,
      isMissing: false,
      lookedAt: -Infinity,
      usedAt: -Infinity,
    };
    accounts.set(key, use);
    expected.set(key, { record, use });
  }
  for (const key of accounts.keys()) {
    if (key.startsWith(`${service.id} `) && !expected.has(key)) {
      accounts.delete(key);
    }
  }
  return [...expected.values()];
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
    use.isMissing = !ids.has(record.identity.id);
    if (use.isMissing) {
      each.said = use.found ? "unused" : "unknown";
      each.isConfirmed = use.found && row.proof === "proved";
    } else {
      use.asks = 0;
      letGo(use);
      use.usedAt = now;
      each.said = "used";
      each.isConfirmed = false;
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
  // Also without another answer: the look may have let go of what was found.
  const again = yield* askedAgain(asked, missing);
  note(
    rows,
    Option.getOrElse(again, () => first.value),
    yield* Clock.currentTimeMillis
  );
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
  return rows.map(({ isConfirmed, row, said, use }) => ({
    key: keyOf(row.service, row.account),
    said: {
      by: owner,
      isChecking:
        row.status === "connected" && said === "unknown" && use.isMissing,
      isConfirmed,
      service: service.id,
      use: said,
    } satisfies UseSaid,
  }));
});

const WORST: readonly Use[] = ["used", "unknown", "unused"];
/** How much there is to say: of two alike, the one connect knows more of. */
const weightOf = ({ isChecking, isConfirmed, use }: UseSaid): number =>
  WORST.indexOf(use) * 2 + (isChecking || isConfirmed ? 1 : 0);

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
    if (before === undefined || weightOf(said) > weightOf(before)) {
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
        use.asks = 0;
        use.lookedAt = -Infinity;
      }
    }
  }
});

/**
 * Looks again, as a list does, where one is not done: at accounts found not in use, since an open page
 * shows an error until it is told, and at those whose last look came to nothing. Answers whether a
 * finding went since the last time, whoever saw it first; a new one tells the pages itself.
 */
export const followUses = Effect.gen(function* followUses() {
  const now = yield* Clock.currentTimeMillis;
  const uses: AccountUse[] = [];
  let isOpen = false;
  for (const asked of yield* askedEntries) {
    for (const each of yield* expectedOf(asked)) {
      const { record, use } = each;
      uses.push(use);
      if (record.status === "connected" && use.found) {
        isOpen = true;
      } else if (record.status === "connected" && use.isMissing) {
        // One whose copy isn't there has a row, or a next hand-over, for that.
        isOpen ||= isDue(use, now) && (yield* copyOf(asked, each)) === "held";
      }
    }
  }
  if (isOpen) {
    yield* usesOf(yield* accountsIncludingSteps());
  }
  const gone = uses.filter(({ hasGone }) => hasGone);
  for (const use of gone) {
    use.hasGone = false;
  }
  return gone.length > 0;
});
