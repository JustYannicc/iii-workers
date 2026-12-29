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
import { askedAgain, copyOf, isDue, lacking } from "./declared-use-look.ts";
import type { Asked } from "./declared-use-look.ts";
import {
  areUsed,
  expectedFor,
  InUse,
  isLookedAt,
  note,
  noteSilence,
  voidUses,
} from "./declared-use.ts";
import type { AccountUse, Expected } from "./declared-use.ts";
import { LastAnswers } from "./last-answers.ts";
import { rereadPages } from "./pages-reread.ts";
import { SharedAnswers } from "./shared-answers.ts";
import { accountsIncludingSteps } from "./steps-accounts.ts";

/** The most a question waits for a second look to hand the copies over and ask again. */
const WITHIN = "4 seconds";

/**
 * What there is to say of an account's use, the least first. Checking: the worker did not answer yet,
 * or its answer lacked the account and a second look goes on. Missing: it lacked it, and the look came
 * to nothing. Unknown: the worker did not say, or the account is not one it is asked about now.
 */
const STATES = ["used", "unknown", "missing", "checking", "unused"] as const;
export type UseState = (typeof STATES)[number];

/** The same with the worker it is about. */
export interface UseSaid {
  readonly by: string;
  /** An unused one: the worker said so again now, while its service takes the sign-in. */
  readonly isConfirmed: boolean;
  /** The service whose copy that worker reads. */
  readonly service: string;
  readonly state: UseState;
}

type Listed = typeof ListedAccount.Type;

/** An expected account by its row. */
interface Row extends Expected {
  readonly row: ServiceAccountRow;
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
  const { description: service } = taken.entry;
  const records = yield* accountsFor(service, handover);
  return yield* expectedFor(service.id, taken.owner, records);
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

/** The listed accounts of an entry's copies that its worker is asked about. */
const rowsOf = (
  { taken }: Asked,
  expected: readonly Expected[],
  listed: readonly Listed[]
): readonly Row[] => {
  const { description: service } = taken.entry;
  const byName = new Map(expected.map((each) => [each.record.account, each]));
  return listed.flatMap((row): readonly Row[] => {
    const each = byName.get(row.account);
    return isServiceAccount(row) &&
      row.service === suiteOf(service) &&
      each !== undefined &&
      row.services.includes(service.id)
      ? [{ ...each, row }]
      : [];
  });
};

/**
 * Asks who the worker acts as, later than `after`, with a second look at whom its answer lacks. Whether
 * it said.
 */
const lookAt = Effect.fnUntraced(function* lookAt(
  asked: Asked,
  rows: readonly Row[],
  after: number
) {
  const answers = yield* SharedAnswers;
  const began = yield* Clock.currentTimeMillis;
  const first = yield* answers.acting(asked.taken.owner, asked.actsAs, after);
  if (Option.isNone(first)) {
    noteSilence(rows, began);
    return false;
  }
  note(rows, first.value);
  const missing = lacking(rows, first.value);
  if (missing.length > 0) {
    const again = yield* askedAgain(asked, missing).pipe(
      Effect.timeoutOption(WITHIN),
      Effect.map(Option.flatten)
    );
    if (Option.isSome(again)) {
      note(rows, again.value);
    }
  }
  return true;
});

/**
 * The question to an entry's worker about the accounts looked for. Its answer rests on just these:
 * another one, or one whose sign-in is another, is a question of its own.
 */
const questionOf = Effect.fnUntraced(function* questionOf(
  asked: Asked,
  rows: readonly Row[]
) {
  const { accounts, looks } = yield* InUse;
  const { owner, id } = asked.taken;
  const stateOf = (use: AccountUse): UseState => {
    if (use.found) {
      return "unused";
    }
    const { lookedAt, said = "checking" } = use;
    // Only a second look that is over says that nothing was found.
    const isOpen = lookedAt === -Infinity || isLookedAt(looks, use);
    return said === "missing" && isOpen ? "checking" : said;
  };
  /** Rows look the same but for these. */
  const drawn = new Set<UseState>(["checking", "unused"]);
  const question = {
    ask: (after: number) =>
      lookAt(asked, rows, after).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `connect could not look whether ${id}'s accounts are in use`,
            cause
          ).pipe(Effect.as(false))
        )
      ),
    basis: rows.map(({ use }) => use.id).join(" "),
    key: id,
    tell: rereadPages,
    words: () =>
      JSON.stringify(
        rows.map(({ key, use }) => {
          // Of what is known now: another may be in its place since the list was read.
          const state = stateOf(accounts.get(key) ?? use);
          return drawn.has(state) ? state : "";
        })
      ),
    worker: owner,
  };
  return { question, stateOf };
});

/** The listed accounts of an entry's copies, with what there is to say of each. */
const useOf = Effect.fnUntraced(function* useOf(
  asked: Asked,
  listed: readonly Listed[],
  waits: boolean
) {
  const { uses } = yield* LastAnswers;
  const rows = rowsOf(asked, yield* expectedOf(asked), listed);
  const lookedFor = rows.filter(isLookedFor);
  const { question, stateOf } = yield* questionOf(asked, lookedFor);
  let hasSaid = false;
  if (lookedFor.length > 0) {
    hasSaid = waits
      ? yield* uses.wait(question)
      : Option.contains(yield* uses.last(question), true);
  }
  return rows.map((each) => {
    const { row, use } = each;
    const state = isLookedFor(each) ? stateOf(use) : "unknown";
    return {
      key: keyOf(row.service, row.account),
      said: {
        by: asked.taken.owner,
        isConfirmed:
          state === "unused" &&
          use.said === "missing" &&
          row.proof === "proved" &&
          hasSaid,
        service: asked.taken.id,
        state,
      } satisfies UseSaid,
    };
  });
});

const saidOf = Effect.fnUntraced(function* saidOf(
  rows: readonly Listed[],
  waits: boolean
) {
  const found = yield* Effect.forEach(
    yield* askedEntries,
    (asked) => useOf(asked, rows, waits),
    { concurrency: "unbounded" }
  );
  const uses = new Map<string, UseSaid>();
  for (const { key, said } of found.flat()) {
    const before = uses.get(key);
    // Of several services of one sign-in, the one there is most to say of.
    if (
      before === undefined ||
      STATES.indexOf(said.state) > STATES.indexOf(before.state)
    ) {
      uses.set(key, said);
    }
  }
  return uses;
});

/**
 * Of each listed account that a worker should act as, by keyOf: whether it does, and which worker, as
 * far as connect knows. The workers are asked behind it. An account no entry's acts_as is for is not
 * among them.
 */
export const usesOf = Effect.fn("connect.usesOf")((rows: readonly Listed[]) =>
  saidOf(rows, false)
);

/** The same for whoever needs the workers' own answers: it waits for them, some seconds each. */
export const usesNow = Effect.fn("connect.usesNow")((rows: readonly Listed[]) =>
  saidOf(rows, true)
);

/**
 * This account was checked: what its worker said of it before is void. For the person, whose page waits
 * for the answer, the worker is asked at once.
 */
export const voidUse = Effect.fnUntraced(function* voidUse(
  suite: string,
  account: string,
  isForPerson: boolean
) {
  for (const asked of yield* askedEntries) {
    if (suiteOf(asked.taken.entry.description) === suite) {
      const expected = yield* expectedOf(asked);
      yield* voidUses(
        expected.filter(({ record }) => record.account === account)
      );
    }
  }
  if (isForPerson) {
    yield* usesNow(yield* accountsIncludingSteps(suite));
  }
});

/**
 * Asks again, while a page is open, where an account is not known to be used: an open page shows what it
 * was told until it is told otherwise.
 */
export const followUses = Effect.gen(function* followUses() {
  const now = yield* Clock.currentTimeMillis;
  const { accounts } = yield* InUse;
  const { uses } = yield* LastAnswers;
  const entries = yield* askedEntries;
  for (const asked of entries.filter(
    ({ taken: { id } }) => uses.isRead(id, now) && !areUsed(accounts, id, now)
  )) {
    const listed = yield* accountsIncludingSteps(
      suiteOf(asked.taken.entry.description)
    );
    const rows = rowsOf(asked, yield* expectedOf(asked), listed).filter(
      isLookedFor
    );
    let isOpen = rows.some(
      ({ use: { found, said } }) =>
        found || said === undefined || said === "unknown"
    );
    for (const each of rows) {
      // One whose copy isn't there has a row, or a next hand-over, for that.
      isOpen ||=
        each.use.said === "missing" &&
        isDue(each.use, now) &&
        (yield* copyOf(asked, each)) === "held";
    }
    if (isOpen) {
      yield* uses.wait((yield* questionOf(asked, rows)).question);
    }
  }
});
