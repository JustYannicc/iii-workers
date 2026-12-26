// The sign-in web-sessions keeps of an account because the site could not confirm it, whether or
// not the account works without it, and whether it is being checked now. Kept on the account, so
// every open Connections page says so, after a reload too. Only web-sessions' list sets and clears
// it.
import { isDeepStrictEqual } from "node:util";

import { Clock, Effect, Option, Struct } from "effect";
import type { Types } from "effect";

import { accountsOf, modifyAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { WebState } from "./callees.ts";
import type { KeptSignIn } from "./contracts.ts";
import { rereadPages } from "./pages-reread.ts";

type WebKept = NonNullable<AccountRecord["web_kept"]>;

/** A check's tab lives for ten minutes. One nobody told the end of is over by then. */
const CHECK_MS = 10 * 60_000;

/** What the list says now; a check that goes on keeps the end it was first given, until that passed. */
const keptIn = (
  { kept_sign_in: said }: WebState,
  before: WebKept | undefined,
  at: number
): WebKept | undefined => {
  if (said === undefined) {
    return;
  }
  const { checking, since } = said;
  if (checking !== true) {
    return { since };
  }
  const until = before?.since === since ? before.checking_until : undefined;
  return until !== undefined && Date.parse(until) > at
    ? { checking_until: until, since }
    : { checking_until: new Date(at + CHECK_MS).toISOString(), since };
};

/** Which list each account was last told of, by the order the lists were asked for. */
const heard = new Map<string, number>();

let asked = 0;

/** Counts a read of web-sessions' list, as it is asked for. */
export const nextList = Effect.sync(() => {
  asked += 1;
  return asked;
});

/**
 * Keeps what web-sessions' list says of it, and has every open Connections page read a change. Two
 * reads can overlap, and nothing in a list dates a kept sign-in or its check: of two lists, the one
 * asked for later (`list`) stands.
 */
export const keepKept = (
  record: AccountRecord,
  state: WebState,
  list?: number
) =>
  Effect.gen(function* keep() {
    const id = record.account_id;
    if (list !== undefined && id !== undefined) {
      if ((heard.get(id) ?? 0) > list) {
        return;
      }
      heard.set(id, list);
    }
    const at = yield* Clock.currentTimeMillis;
    const written = yield* modifyAccount(record, (stored) => {
      const kept = keptIn(state, stored.web_kept, at);
      if (isDeepStrictEqual(kept, stored.web_kept)) {
        return Option.none();
      }
      return Option.some(
        kept === undefined
          ? Struct.omit(stored, ["web_kept"])
          : { ...stored, web_kept: kept }
      );
    });
    if (Option.isSome(written)) {
      yield* rereadPages;
    }
  });

/** The kept sign-ins, by `service/account`, for connect's own page. */
export const keptSignIns = Effect.fnUntraced(function* keptSignIns(
  service?: string
) {
  const at = yield* Clock.currentTimeMillis;
  return new Map(
    (yield* accountsOf(service)).flatMap(
      ({ account, service: suite, web_kept: kept }) => {
        if (kept === undefined) {
          return [];
        }
        const shown: Types.Mutable<typeof KeptSignIn.Type> = {
          since: kept.since,
        };
        if (
          kept.checking_until !== undefined &&
          Date.parse(kept.checking_until) > at
        ) {
          shown.checking = true;
        }
        return [[`${suite}/${account}`, shown] as const];
      }
    )
  );
});
