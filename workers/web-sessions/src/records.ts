/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What web-sessions keeps in iii's `state`: each account's state with the vault references it
// may sign in with. No secret is kept here, and nothing that decides where a session goes or
// where a password is typed (that is the registry's, registry.ts).
import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";
import {
  stateGet,
  stateList,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

import { changed, Login, SiteUnavailable, Why } from "./contracts.ts";
import type { AccountState } from "./contracts.ts";
import { siteEntry } from "./registry.ts";

const ACCOUNTS = "web-sessions.accounts";

export const Account = Schema.Struct({
  account: Schema.String,
  checked_at: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Login),
  site: Schema.String,
  state: Schema.Literals(["connected", "needs_person", "signing_in"]),
  why: Schema.optionalKey(Why),
});
export type Account = typeof Account.Type;
export type SignInFinished = (saved: Account) => Effect.Effect<void>;

const unavailable = (site: string) => (failure: { readonly message: string }) =>
  new SiteUnavailable({
    reason: `iii's state worker: ${failure.message}`,
    site,
  });

const decodeOr = <A>(
  schema: Schema.Codec<A, unknown>,
  value: unknown
): Option.Option<A> =>
  value === null || value === undefined
    ? Option.none()
    : Option.getSuccess(Schema.decodeUnknownResult(schema)(value));

/** A site's description, as its owner last registered it (registry.ts). */
export const findSite = (id: string) =>
  siteEntry(id).pipe(Effect.map(Option.map((e) => e.value.site)));

export const accountKey = (site: string, account: string) =>
  `${site}/${account}`;

export const findAccount = (site: string, account: string) =>
  call(stateGet, { key: accountKey(site, account), scope: ACCOUNTS }).pipe(
    Effect.map((value) => decodeOr(Account, value)),
    Effect.mapError(unavailable(site))
  );

export const listAccounts = (site?: string) =>
  call(stateList, { scope: ACCOUNTS }).pipe(
    Effect.map((values) =>
      values
        .flatMap((value) => Option.toArray(decodeOr(Account, value)))
        .filter((a) => site === undefined || a.site === site)
        .toSorted((a, b) =>
          accountKey(a.site, a.account).localeCompare(
            accountKey(b.site, b.account)
          )
        )
    ),
    Effect.mapError(unavailable(site ?? "web-sessions"))
  );

/** What others may see of an account: never its login references. */
export const publicState = (a: Account): AccountState => {
  const { login: _login, ...shown } = a;
  return shown;
};

/**
 * Store an account's new state, and tell observers when its state or reason changed. The
 * event is best effort: an account is never left unsaved because nobody listened.
 */
export const saveAccount = (
  next: Account,
  expected?: Option.Option<Account>,
  finished?: SignInFinished
) =>
  Effect.gen(function* save() {
    const before = expected ?? (yield* findAccount(next.site, next.account));
    const write = {
      key: accountKey(next.site, next.account),
      scope: ACCOUNTS,
      value: next,
    };
    if (expected === undefined) {
      yield* call(stateSet, write).pipe(
        Effect.mapError(unavailable(next.site))
      );
    } else {
      // Continue may have connected the account since this start read it.
      const { swapped } = yield* call(stateSwap, {
        ...write,
        expected: Option.getOrUndefined(expected),
      }).pipe(Effect.mapError(unavailable(next.site)));
      if (!swapped) {
        return yield* new SiteUnavailable({
          site: next.site,
          reason: "The account changed. Check its sign-in before trying again.",
        });
      }
    }
    // Make the result readable before its hint, even for two identical refusals.
    if (finished !== undefined) {
      yield* finished(next);
    }
    const moved = Option.match(before, {
      onNone: () => true,
      onSome: (b) =>
        b.state !== next.state || b.why !== next.why || b.fix !== next.fix,
    });
    // Raised once. When it is refused or fails (a new connection's first calls arrive without
    // the engine naming their caller), the call's wide event says why: observers reconcile from
    // web-sessions::accounts::list, which carries the same fields.
    if (moved || finished !== undefined) {
      yield* call(changed, publicState(next)).pipe(
        Effect.catch((error) =>
          Effect.serviceOption(EvlogLogger).pipe(
            Effect.flatMap((found) =>
              Option.isSome(found)
                ? Effect.sync(() => {
                    found.value.set({
                      web: {
                        changed_not_raised:
                          error._tag === "CallFailed" ? error.code : error._tag,
                      },
                    });
                  })
                : Effect.void
            )
          )
        )
      );
    }
  });

export const removeAccount = (site: string, account: string) =>
  call(stateTake, { key: accountKey(site, account), scope: ACCOUNTS }).pipe(
    Effect.map((value) => value !== null && value !== undefined),
    Effect.mapError(unavailable(site))
  );
