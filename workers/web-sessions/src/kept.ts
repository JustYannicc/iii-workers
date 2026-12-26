/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Which accounts have a sign-in kept that the site's check could not confirm, for the list to say:
// the sign-in itself is in the account's secret (unconfirmed.ts), which a list never opens. Kept
// beside the account's record, never in it, as missed checks are (missed.ts). Whether one is being
// checked is known only to the process that checks it, so a restart leaves none behind.
import { Effect, Layer, Option, Schedule, Schema } from "effect";
import { call, saidOnce } from "iii-effect";
import { stateGet, stateList, stateSet, stateTake } from "iii-effect/state";

import type { listAccounts as listed } from "./account-contracts.ts";
import { changed } from "./contracts.ts";
import { looksLeft } from "./looks-again.ts";
import { readMissed, shownMissed } from "./missed.ts";
import {
  accountKey,
  announce,
  findAccount,
  listAccounts,
  publicState,
} from "./records.ts";
import type { Account } from "./records.ts";
import type { Unconfirmed } from "./store.ts";

const SCOPE = "web-sessions.kept";

const Kept = Schema.Struct({
  account: Schema.String,
  /** Which sign-in it is: a newer one can take its place. */
  id: Schema.String,
  since: Schema.String,
  site: Schema.String,
});
export type Kept = typeof Kept.Type;

const decode = Schema.decodeUnknownOption(Kept);

/** Every account's, by account. */
export const allKept = call(stateList, { scope: SCOPE }).pipe(
  Effect.map(
    (values): ReadonlyMap<string, Kept> =>
      new Map(
        values
          .flatMap((value) => Option.toArray(decode(value)))
          .map((kept) => [accountKey(kept.site, kept.account), kept])
      )
  )
);

/** The ids of the kept sign-ins this process is checking now. */
const checking = new Set<string>();

/** Whether this process is checking this very sign-in now: a newer one in its place is not. */
export const isBeingChecked = (id: string) => checking.has(id);

type Shown = Pick<
  (typeof listed.output.Type)["accounts"][number],
  "kept_sign_in"
>;

/** What a list says of it. */
export const shownKept = (kept: Kept | undefined): Shown => {
  if (kept === undefined) {
    return {};
  }
  const { id, since } = kept;
  return {
    kept_sign_in: isBeingChecked(id) ? { checking: true, since } : { since },
  };
};

/** The account as every event of it says it, with the checks it misses and the looks to come. */
const asTold = (rec: Account) =>
  Effect.gen(function* telling() {
    const { missed } = yield* readMissed(rec.site, rec.account);
    return {
      ...publicState(rec),
      ...shownMissed(rec, missed),
      ...(yield* looksLeft(rec)),
    };
  });

/** Has observers read the list again, for what it says beside the account's own state. */
const tell = (site: string, account: string) =>
  Effect.gen(function* telling() {
    const rec = Option.getOrUndefined(yield* findAccount(site, account));
    if (rec !== undefined) {
      yield* announce(yield* asTold(rec));
    }
  });

/**
 * Brings what the list says in step with what the account's secret holds now, and has observers
 * read it when that moved; `quietly` where the caller announces the account right after. One that
 * failed is put right by the hourly job.
 */
export const noteKept = (
  { account, site }: Pick<Account, "account" | "site">,
  held: Option.Option<Pick<Unconfirmed, "id" | "kept_at">>,
  quietly = false
) =>
  Effect.gen(function* note() {
    const at = { key: accountKey(site, account), scope: SCOPE };
    const before = decode(yield* call(stateGet, at));
    const id = held.pipe(Option.map((kept) => kept.id));
    if (Option.getOrUndefined(id) === Option.getOrUndefined(before)?.id) {
      return;
    }
    yield* Option.match(held, {
      onNone: () => call(stateTake, at).pipe(Effect.asVoid),
      onSome: (kept) =>
        call(stateSet, {
          ...at,
          value: {
            account,
            id: kept.id,
            since: kept.kept_at,
            site,
          } satisfies Kept,
        }).pipe(Effect.asVoid),
    });
    if (!quietly) {
      yield* tell(site, account);
    }
  }).pipe(
    saidOnce(`noting the kept sign-in of ${site}/${account}`, { say: "kind" }),
    Effect.asVoid
  );

/** Marks the check of a kept sign-in as running. Called under the account's lock. */
export const beginCheck = (id: string) =>
  Effect.sync(() => {
    checking.add(id);
  });

/** Has observers read the account again; never fails the check it is told of. */
export const told = ({ account, site }: Account) =>
  tell(site, account).pipe(
    saidOnce(`telling of a check of ${site}/${account}`, { say: "kind" }),
    Effect.asVoid
  );

/** Its end, whatever became of the check: observers hear of it even when nothing else changed. */
export const endCheck = (rec: Account, id: string) =>
  Effect.sync(() => {
    checking.delete(id);
  }).pipe(Effect.andThen(told(rec)));

/** Has observers read every account with a kept sign-in again. */
export const tellOfKept = Effect.gen(function* telling() {
  const kept = yield* allKept;
  if (kept.size === 0) {
    return;
  }
  for (const rec of yield* listAccounts()) {
    if (kept.has(accountKey(rec.site, rec.account))) {
      yield* call(changed, yield* asTold(rec));
    }
  }
});

/**
 * At start: a check the last process was making ended with it, and nobody was told. Tried again
 * until the engine names this worker as the one that calls.
 */
export const keptAtStart = Layer.effectDiscard(
  tellOfKept.pipe(
    Effect.retry({ schedule: Schedule.exponential("1 second"), times: 5 }),
    saidOnce("telling of the kept sign-ins after the start", { say: "kind" }),
    Effect.forkDetach,
    Effect.asVoid
  )
);
