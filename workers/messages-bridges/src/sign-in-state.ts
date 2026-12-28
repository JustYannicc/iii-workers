// Which bridge login each of connect's accounts is, kept in iii's state when a sign-in finishes, so
// `forget` can log that login out when the person removes the account. Network and login id only:
// the session itself stays in the bridge's database. A live login is never replaced, and a login a
// sign-in started and abandoned is ended by its id in that flow (sign-in.ts). A network keeps as
// many accounts here as connect names, each its own login: a sign-in for a name whose login is
// live, or held back by its network, is refused before it reaches the bridge; a name whose login
// needs a new sign-in signs in again,
// and done replaces exactly what the name had as the sign-in started; a login another name already
// keeps (the same phone signed in under a second name) is refused at done and left as it is, never
// logged out; a second login while some of the network's chats name no account is refused
// (receivers.ts); a login that cannot be kept otherwise is ended; forget ends only a login no other
// name keeps, under the bridge's lock (sign-in.ts); and a logout that gets no answer is not a
// sign-out, so the name stays kept for a retry.
// Records of the old per-network claim (scope `messages-bridges-networks`) may still be in iii's
// state: nothing reads or writes that scope any more.
import { StepUnavailable } from "connect/worker-steps";
import { Clock, Duration, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import {
  stateGet,
  stateKeys,
  stateList,
  stateSwap,
  stateTake,
} from "iii-effect/state";

import { cancelLogin, loginsOf, logout } from "./bridges.ts";
import type { BridgeLogin } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import { accountId, endsAtOf, signInAt } from "./portals.ts";
import { withoutReceiver, wouldShareRooms } from "./receivers.ts";
import { settings } from "./settings.ts";
import { isUnconfirmed } from "./sign-in-unconfirmed.ts";
import { bindOwner, matchesOwner } from "./unbound.ts";

/**
 * One key per account of each row (`<service>/<account>`), so two sign-ins finishing at once never
 * write the same value, and an account of one network is never another's.
 */
const SCOPE = "messages-bridges-accounts";

/** An account of connect's row. */
interface Row {
  readonly account: string;
  readonly service: string;
}

const keyOf = (row: Row) => `${row.service}/${row.account}`;

/**
 * Which login of which network a name keeps, and when it was kept (`kept_at`, ISO): the look
 * raises only what was sent from then on. A record from before `kept_at` was kept has none.
 */
const Kept = Schema.Struct({
  kept_at: Schema.optionalKey(Schema.String),
  login: Schema.String,
  network: Schema.String,
});
/** Which login of which network a name keeps. */
export type KeptLogin = typeof Kept.Type;

/** Whether two records name the same login: both none, or the same login of the same network. */
const sameRecord = (a: Option.Option<KeptLogin>, b: Option.Option<KeptLogin>) =>
  Option.isNone(a)
    ? Option.isNone(b)
    : Option.exists(
        b,
        (each) =>
          each.login === a.value.login && each.network === a.value.network
      );

const unavailable = (reason: string) =>
  new StepUnavailable({ reason: reason.slice(0, 300) });

const notAnswering = () => unavailable("iii's state did not answer; try again");

/** What a name keeps, as stored and as read. */
const keptUnder = (row: Row) =>
  call(stateGet, { key: keyOf(row), scope: SCOPE }).pipe(
    Effect.map((raw) => ({ kept: Schema.decodeUnknownOption(Kept)(raw), raw })),
    Effect.mapError(notAnswering)
  );

/**
 * What a name keeps as a sign-in for it starts, as stored: the sign-in may replace exactly that at
 * done, and nothing it changed to meanwhile.
 */
export const recordAtStart = (row: Row) =>
  keptUnder(row).pipe(Effect.map(({ kept }) => kept));

/** Whether the bridge has a login that needs no new sign-in: good, or held back by its network. */
const isLive = (
  bridge: Bridge,
  logins: readonly BridgeLogin[],
  login: string
) =>
  signInAt(
    bridge.network,
    logins.find((each) => each.id === login)
  ) !== "needed";

/** The bridge's logins, or why it did not say. */
const loginsAt = (bridge: Bridge) =>
  loginsOf(bridge).pipe(
    Effect.mapError(() =>
      unavailable("the bridge did not say how its logins are; try again")
    )
  );

/**
 * How the login a name keeps is, or none kept: good (connected or on its way), so a sign-in for
 * that name would replace a working session; held back by its network, where a new one does not
 * help; or needed, one the bridge no longer has, that is signed out, or that its network said it will
 * end, which may be signed in again. Read
 * from the bridge's own report of its logins, which starts nothing there.
 */
export const keptSignInOf = (bridge: Bridge, row: Row) =>
  Effect.gen(function* reading() {
    const { kept } = yield* keptUnder(row);
    if (Option.isNone(kept)) {
      return "needed";
    }
    const { login } = kept.value;
    const logins = yield* loginsAt(bridge);
    const own = logins.find((each) => each.id === login);
    // Its network said when it ends the login: linked again it is the same login, and another one
    // is not kept while this one is live (keepAccount).
    return endsAtOf(own) === undefined
      ? signInAt(bridge.network, own)
      : "needed";
  });

/**
 * Whether a login signed in now beside those `mine` names would share chats with another: the
 * bridge lists another login while some of the network's chats name no account (receivers.ts).
 * When the bridge or the homeserver cannot say, it fails: a sign-in that cannot tell does not go on.
 */
export const sharesRooms = (bridge: Bridge, mine: readonly string[]) =>
  wouldShareRooms(bridge, mine).pipe(
    Effect.mapError(() =>
      unavailable(
        "the bridge or the homeserver did not say which chats each login holds; try again"
      )
    )
  );

/** Every login a name here keeps, as `<network>/<login>`. */
export const keptLogins = call(stateList, { scope: SCOPE }).pipe(
  Effect.map(
    (all) =>
      new Set(
        all.flatMap((value) =>
          Option.match(Schema.decodeUnknownOption(Kept)(value), {
            onNone: () => [],
            onSome: (each) => [`${each.network}/${each.login}`],
          })
        )
      )
  ),
  Effect.mapError(notAnswering)
);

/**
 * When each kept login was kept, as `<network>/<login>` to the time in milliseconds, or none for a
 * record from before kept_at was kept. Two names keeping one login (kept so before done refused a
 * login another name keeps) give the later time.
 */
export const keptSince = call(stateList, { scope: SCOPE }).pipe(
  Effect.map((all) => {
    const since = new Map<string, number | undefined>();
    for (const value of all) {
      const kept = Schema.decodeUnknownOption(Kept)(value);
      if (Option.isSome(kept)) {
        const key = `${kept.value.network}/${kept.value.login}`;
        const at =
          kept.value.kept_at === undefined
            ? undefined
            : Date.parse(kept.value.kept_at);
        const before = since.get(key);
        since.set(
          key,
          at === undefined || Number.isNaN(at)
            ? before
            : Math.max(at, before ?? at)
        );
      }
    }
    return since;
  }),
  Effect.mapError(notAnswering)
);

/**
 * Draws a line for each account kept before keep times were recorded (a record without
 * `kept_at`): `atFor` gives its time by account id, taken by the look before its sync. Each is
 * written by compare-and-set on exactly the record read, so a record that gained a `kept_at`
 * meanwhile (a sign-in) is never moved. The account ids whose line was written; one that could not
 * be is tried again on the next look.
 */
export const drawMissingLines = (atFor: (account: string) => number) =>
  Effect.gen(function* drawing() {
    const { keys } = yield* call(stateKeys, { scope: SCOPE }).pipe(
      Effect.mapError(notAnswering)
    );
    const drawn = new Set<string>();
    for (const key of keys) {
      const raw = yield* call(stateGet, { key, scope: SCOPE }).pipe(
        Effect.mapError(notAnswering)
      );
      const kept = Schema.decodeUnknownOption(Kept)(raw);
      if (Option.isSome(kept) && kept.value.kept_at === undefined) {
        const account = accountId(kept.value.network, kept.value.login);
        const swapped = yield* call(stateSwap, {
          expected: raw,
          key,
          scope: SCOPE,
          value: {
            kept_at: new Date(atFor(account)).toISOString(),
            login: kept.value.login,
            network: kept.value.network,
          },
        }).pipe(Effect.mapError(notAnswering));
        if (swapped.swapped) {
          drawn.add(account);
        }
      }
    }
    return drawn;
  });

/** Each account kept here: connect's name for it, its row's service, and the login it is. */
export const keptAccounts = Effect.gen(function* listing() {
  const { keys } = yield* call(stateKeys, { scope: SCOPE }).pipe(
    Effect.mapError(notAnswering)
  );
  const accounts: {
    readonly account: string;
    readonly service: string;
    readonly kept: KeptLogin;
  }[] = [];
  for (const key of keys) {
    const at = key.indexOf("/");
    const raw = yield* call(stateGet, { key, scope: SCOPE }).pipe(
      Effect.mapError(notAnswering)
    );
    const kept = Schema.decodeUnknownOption(Kept)(raw);
    if (at > 0 && Option.isSome(kept)) {
      accounts.push({
        account: key.slice(at + 1),
        kept: kept.value,
        service: key.slice(0, at),
      });
    }
  }
  return accounts;
});

/** How many names here keep that login of the network. */
const keepers = (kept: typeof Kept.Type) =>
  call(stateList, { scope: SCOPE }).pipe(
    Effect.map(
      (all) =>
        all.filter((value) =>
          Option.exists(
            Schema.decodeUnknownOption(Kept)(value),
            (each) => each.login === kept.login && each.network === kept.network
          )
        ).length
    ),
    Effect.mapError(notAnswering)
  );

/** What a bridge answers a logout of a login it does not have, among other things. */
const NOT_FOUND = 404;

/**
 * Logs a login out at its bridge: true when the bridge ended it, false when it no longer has it.
 * A 404 alone does not say so (a wrong route, another user's login), so the bridge's own list of
 * logins must not show it. Any other answer, or none within `logoutSeconds`, is not a sign-out: it
 * fails, so nothing that keeps the login is forgotten and a retry can still end it.
 */
export const logoutAt = (bridge: Bridge, login: string) =>
  Effect.gen(function* loggingOut() {
    const { logoutSeconds } = yield* settings.get;
    const within = Duration.seconds(logoutSeconds);
    return yield* logout(bridge, login).pipe(
      Effect.timeout(within),
      Effect.as(true),
      Effect.catchIf(
        (failed) => failed._tag === "Refused" && failed.status === NOT_FOUND,
        (failed) =>
          loginsOf(bridge).pipe(
            Effect.timeout(within),
            Effect.mapError(() => failed),
            Effect.flatMap((logins) =>
              logins.some((each) => each.id === login)
                ? Effect.fail(failed)
                : Effect.succeed(false)
            )
          )
      ),
      // The bridge's own words may name the login: only how it answered goes on.
      Effect.mapError((failed) =>
        unavailable(
          failed._tag === "Refused"
            ? `the bridge refused to log the login out (${failed.status ?? "no status"})`
            : "the bridge did not answer the logout"
        )
      )
    );
  });

/**
 * Ends a login at its bridge unless a name here keeps it (`heldHere` names held by the name being
 * replaced do not count). When iii's state cannot say, it fails and the login stays: another name
 * may keep it, and the sweep ends it once the state answers if none does.
 */
export const logOutUnkept = (
  bridge: Bridge,
  kept: typeof Kept.Type,
  heldHere: number
) =>
  Effect.gen(function* loggingOut() {
    if (
      (yield* keepers(kept)) > heldHere ||
      // Another sign-in's, which waits for the person's yes: only their no ends it.
      (yield* isUnconfirmed(kept.network, kept.login))
    ) {
      return false;
    }
    return yield* logoutAt(bridge, kept.login);
  });

/** The name other than this one that keeps that login of the network, if any (connect's label). */
const keptByAnother = (row: Row, kept: typeof Kept.Type) =>
  Effect.gen(function* another() {
    const { keys } = yield* call(stateKeys, { scope: SCOPE }).pipe(
      Effect.mapError(notAnswering)
    );
    for (const key of keys) {
      if (key !== keyOf(row)) {
        const other = Schema.decodeUnknownOption(Kept)(
          yield* call(stateGet, { key, scope: SCOPE }).pipe(
            Effect.mapError(notAnswering)
          )
        );
        if (
          Option.exists(
            other,
            (each) => each.login === kept.login && each.network === kept.network
          )
        ) {
          return Option.some(key.slice(key.indexOf("/") + 1));
        }
      }
    }
    return Option.none<string>();
  });

/**
 * What keeping a finished login came to: kept, saying whether it replaced another login of this
 * name (ended at the bridge first); or not kept, since another name keeps that same login here
 * (`same_login`), the name's record changed since the sign-in started, the login it would
 * replace is live again, or it would share chats that name no account with another login.
 */
export type Keeping =
  | { readonly kept: true; readonly replaced: boolean }
  | {
      readonly kept: false;
      readonly why: "same_login";
      readonly holder: string;
    }
  | {
      readonly kept: false;
      readonly why:
        | "changed"
        | "live"
        | "held"
        | "not_split"
        | "history"
        | "ended";
    };

/**
 * Keeps which login a name is; the caller runs it under its bridge's lock, so two names finishing
 * at once are kept one after the other. A login another name already keeps is not kept for this
 * one (`same_login`): it is the same login, so the caller leaves it as it is. Then the name's record
 * must still be what it was when the sign-in started (`atStart`), and the write is a compare-and-set
 * on exactly that, so a login kept meanwhile (a second sign-in of the same name finishing first) is
 * never replaced.
 * A login being replaced must still need a new sign-in. A login beside another at the bridge while
 * some of the network's chats name no account is not kept (`not_split`, receivers.ts), asked here
 * again since another sign-in may have been kept since this one started. A replaced login is
 * logged out first only while no other sign-in is at the bridge (`alone`) and no other name keeps
 * it; otherwise, or when the logout gets no answer, it is left at the bridge, found, and the keep
 * goes on.
 */
export const keepAccount = (
  bridge: Bridge,
  row: Row,
  kept: typeof Kept.Type,
  atStart: Option.Option<KeptLogin>,
  alone: () => boolean
) =>
  Effect.gen(function* keeping() {
    const holder = yield* keptByAnother(row, kept);
    if (Option.isSome(holder)) {
      return {
        holder: holder.value,
        kept: false,
        why: "same_login",
      } satisfies Keeping;
    }
    const now = yield* keptUnder(row);
    if (!sameRecord(now.kept, atStart)) {
      return { kept: false, why: "changed" } satisfies Keeping;
    }
    const replaced = now.kept.pipe(
      Option.filter(
        (each) => each.login !== kept.login || each.network !== kept.network
      )
    );
    // A forget can finish between the scan and this step. A completed scan alone
    // does not establish that its login is still present.
    const listed = yield* loginsAt(bridge);
    if (!isLive(bridge, listed, kept.login)) {
      return { kept: false, why: "ended" } satisfies Keeping;
    }
    const previous = yield* keptLogins;
    const otherHere = [...previous].some(
      (key) =>
        key.startsWith(`${bridge.network}/`) &&
        key !== `${bridge.network}/${kept.login}`
    );
    const otherThere = listed.some(
      (each) =>
        each.id !== kept.login &&
        !Option.exists(now.kept, (old) => old.login === each.id)
    );
    const original = yield* matchesOwner(bridge.network, kept.login).pipe(
      Effect.mapError(notAnswering)
    );
    if (otherThere || otherHere || !original) {
      const unbound = yield* withoutReceiver.pipe(
        Effect.mapError(() =>
          unavailable("The chats could not be checked. Try again.")
        )
      );
      if (unbound.has(bridge.network)) {
        return {
          kept: false,
          why: otherThere ? "not_split" : "history",
        } satisfies Keeping;
      }
    }
    if (Option.isSome(replaced)) {
      // It may have come back since the sign-in started: a live login is never replaced.
      const { login: old } = replaced.value;
      const signIn = signInAt(
        bridge.network,
        listed.find((each) => each.id === old)
      );
      if (signIn !== "needed") {
        return {
          kept: false,
          why: signIn === "held" ? "held" : "live",
        } satisfies Keeping;
      }
      yield* bindOwner(bridge.network, replaced.value.login).pipe(
        Effect.mapError(notAnswering)
      );
      yield* (
        alone()
          ? logOutUnkept(bridge, replaced.value, 1)
          : Effect.fail(unavailable("another sign-in is at this bridge"))
      ).pipe(
        Effect.catchTag("StepUnavailable", () =>
          Effect.logWarning(
            "The login a sign-in replaced was not logged out; it is left at the bridge, listed as found"
          )
        )
      );
    }
    // When it was kept: the look raises only what was sent from then on, so a sign-in's
    // backfilled history is never raised as new. The line moves only with the login: a sign-in
    // again that keeps the same login keeps the earlier time (or none, for a record from before
    // keep times), so messages sent while it needed the person, and not yet looked at, are still
    // raised; another login brings history of its own and a new time. The compare-and-set still
    // expects exactly what was read, so the reuse is of the time that record holds.
    const keptNow = new Date(yield* Clock.currentTimeMillis).toISOString();
    const sameLogin = Option.isNone(replaced) ? now.kept : Option.none();
    const keptAt = Option.isSome(sameLogin)
      ? Option.fromUndefinedOr(sameLogin.value.kept_at)
      : Option.some(keptNow);
    const swapped = yield* call(stateSwap, {
      expected: now.raw ?? undefined,
      key: keyOf(row),
      scope: SCOPE,
      value: Option.match(keptAt, {
        onNone: () => ({ login: kept.login, network: kept.network }),
        onSome: (at) => ({
          kept_at: at,
          login: kept.login,
          network: kept.network,
        }),
      }),
    }).pipe(
      Effect.mapError(() =>
        unavailable("iii's state did not keep the new account; sign in again")
      )
    );
    return swapped.swapped
      ? ({ kept: true, replaced: Option.isSome(replaced) } satisfies Keeping)
      : ({ kept: false, why: "changed" } satisfies Keeping);
  });

/**
 * Logs a name's login out at its bridge and forgets which login it was; false when nothing was
 * kept for it, the bridge no longer had that login, or another name still keeps it (then only this
 * name is forgotten). A logout that gets no answer fails, and the name stays kept for a retry.
 */
export const forgetAccount = (row: Row) =>
  Effect.gen(function* forgetting() {
    const { kept } = yield* keptUnder(row);
    if (Option.isNone(kept)) {
      return false;
    }
    const take = call(stateTake, { key: keyOf(row), scope: SCOPE }).pipe(
      Effect.mapError(() =>
        unavailable("iii's state did not forget the account; try again")
      )
    );
    // Another of connect's names keeping the same login (the same phone kept under two names, from
    // before done refused a login another name keeps): the login is that name's too, so only this
    // name goes.
    if ((yield* keepers(kept.value)) > 1) {
      yield* take;
      return false;
    }
    const { bridges } = yield* Machine;
    const bridge = bridges.find((each) => each.network === kept.value.network);
    if (bridge === undefined) {
      return yield* unavailable(
        `no ${kept.value.network} bridge is named in MESSAGES_BRIDGES_NETWORKS, so its login cannot be logged out`
      );
    }
    // Preserve ownership even when the phone already ended the login.
    yield* bindOwner(bridge.network, kept.value.login).pipe(
      Effect.mapError(notAnswering)
    );
    const loggedOut = yield* logoutAt(bridge, kept.value.login);
    yield* take;
    return loggedOut;
  });

/**
 * Stops a login in progress at the bridge: true when it stopped it, false when the bridge no longer
 * had it (gone, timed out, or finished unseen). Either way nothing more of that process is asked;
 * a login it finished unseen is found.
 */
export const stopProcess = (bridge: Bridge, process: string) =>
  cancelLogin(bridge, process).pipe(
    Effect.as(true),
    Effect.catchTag("Refused", () => Effect.succeed(false)),
    // The bridge's own words may name a login or a phone: only that it did not answer goes on.
    Effect.mapError(() =>
      unavailable("the bridge did not answer stopping a sign-in")
    )
  );
