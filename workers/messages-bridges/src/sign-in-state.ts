// Which bridge login each of connect's accounts is, kept in iii's state when a sign-in finishes, so
// `forget` can log that login out when the person removes the account. Network and login id only:
// the session itself stays in the bridge's database. A live login is never replaced, and a login a
// sign-in started and abandoned is ended by its id in that flow (sign-in.ts): a network keeps
// one account here, claimed for one name at a time, so a sign-in of a second is refused before it
// reaches the bridge, as is one for a name whose login is live; a name whose login needs the person
// signs in again, and done replaces exactly what the name had as the sign-in started; a login that
// cannot be kept is ended; forget ends only a login no other name keeps; and a logout that gets no
// answer is not a sign-out, so the name stays kept for a retry.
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
import { accountId, accountOf } from "./portals.ts";
import { settings } from "./settings.ts";

/**
 * One key per account of each row (`<service>/<account>`), so two sign-ins finishing at once never
 * write the same value, and an account of one network is never another's.
 */
const SCOPE = "messages-bridges-accounts";
/** Which name holds each network's account (`<service>` → `{ account }`). */
const NETWORKS = "messages-bridges-networks";

/** An account of connect's row. */
interface Row {
  readonly account: string;
  readonly service: string;
}

const keyOf = (row: Row) => `${row.service}/${row.account}`;

/** The name that holds a network's account here: one at a time, so two names are never both kept. */
const Claim = Schema.Struct({ account: Schema.String });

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

/** The accounts kept for a row's service other than this one, by name. */
const othersOf = (row: Row) =>
  call(stateKeys, { scope: SCOPE }).pipe(
    Effect.map(({ keys }) =>
      keys.filter(
        (key) => key.startsWith(`${row.service}/`) && key !== keyOf(row)
      )
    ),
    Effect.mapError(notAnswering)
  );

/**
 * Whether the network of a row already has another account here, kept or holding the network's
 * claim: one login per network, so a second sign-in is refused before it reaches the bridge. A
 * claim left without its account (a forget whose release failed) blocks it until the sweep lets
 * that claim go (`releaseStaleClaims`).
 */
export const anotherAccountKept = (row: Row) =>
  Effect.gen(function* another() {
    if ((yield* othersOf(row)).length > 0) {
      return true;
    }
    const holder = yield* call(stateGet, {
      key: row.service,
      scope: NETWORKS,
    }).pipe(Effect.mapError(notAnswering));
    return Option.exists(
      Schema.decodeUnknownOption(Claim)(holder),
      (each) => each.account !== row.account
    );
  });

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

/** The bridge's logins, or why it did not say. */
const loginsAt = (bridge: Bridge) =>
  loginsOf(bridge).pipe(
    Effect.mapError(() =>
      unavailable("the bridge did not say how its logins are; try again")
    )
  );

/** Whether a login the bridge lists is live: anything but needing the person. */
const isLive = (
  bridge: Bridge,
  logins: readonly BridgeLogin[],
  login: string
) => {
  const found = logins.find((each) => each.id === login);
  return (
    found !== undefined &&
    accountOf(bridge.network, found).status !== "needs_person"
  );
};

/**
 * Whether the login a name keeps is live: the bridge reports it connected or on its way (anything
 * but needing the person), so a sign-in for that name would replace a working session. One the
 * bridge no longer has, or that needs the person, may be replaced. Read from the bridge's own
 * report of its logins, which starts nothing there.
 */
export const liveLoginOf = (bridge: Bridge, row: Row) =>
  Effect.gen(function* reading() {
    const { kept } = yield* keptUnder(row);
    if (Option.isNone(kept)) {
      return false;
    }
    return isLive(bridge, yield* loginsAt(bridge), kept.value.login);
  });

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
 * record from before kept_at was kept. Two names keeping one login (kept so before one network
 * kept one account) give the later time.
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
    if ((yield* keepers(kept)) > heldHere) {
      return false;
    }
    return yield* logoutAt(bridge, kept.login);
  });

/**
 * Takes the network for a name by compare-and-set on its claim (`<service>`): true when this name
 * holds it now, and whether it was taken by this call; false when another name holds it.
 */
const claimNetwork = (row: Row) =>
  Effect.gen(function* claiming() {
    const taken = yield* call(stateSwap, {
      expected: undefined,
      key: row.service,
      scope: NETWORKS,
      value: { account: row.account },
    }).pipe(Effect.mapError(notAnswering));
    if (taken.swapped) {
      return { fresh: true, held: true };
    }
    const holder = Schema.decodeUnknownOption(Claim)(taken.current);
    return {
      fresh: false,
      held: Option.exists(holder, (each) => each.account === row.account),
    };
  });

/** Lets go of a network's claim when this name holds it. */
const releaseNetwork = (row: Row) =>
  Effect.gen(function* releasing() {
    const holder = yield* call(stateGet, {
      key: row.service,
      scope: NETWORKS,
    }).pipe(Effect.mapError(notAnswering));
    if (
      Option.exists(
        Schema.decodeUnknownOption(Claim)(holder),
        (each) => each.account === row.account
      )
    ) {
      yield* call(stateTake, { key: row.service, scope: NETWORKS }).pipe(
        Effect.mapError(notAnswering)
      );
    }
  });

/**
 * What keeping a finished login came to: kept, saying whether it replaced another login of this
 * name (ended at the bridge first); or not kept, since another account of the network is kept here
 * now, the name's record changed since the sign-in started, or the login it would replace is live
 * again.
 */
export type Keeping =
  | { readonly kept: true; readonly replaced: boolean }
  | {
      readonly kept: false;
      readonly why: "another_account" | "changed" | "live";
    };

/**
 * Keeps which login a name is; the caller runs it under its bridge's lock. The network is claimed
 * for the name first, so two names are never both kept; then the name's record must still be what
 * it was when the sign-in started (`atStart`), and the write is a compare-and-set on exactly that,
 * so a login kept meanwhile (a second sign-in of the same name finishing first) is never replaced.
 * A login being replaced must still need the person. It is logged out first only while no other
 * sign-in is at the bridge (`alone`) and no other name keeps it; otherwise, or when the logout gets
 * no answer, it is left at the bridge, found, and the keep goes on.
 */
export const keepAccount = (
  bridge: Bridge,
  row: Row,
  kept: typeof Kept.Type,
  atStart: Option.Option<KeptLogin>,
  alone: () => boolean
) =>
  Effect.gen(function* keeping() {
    if ((yield* othersOf(row)).length > 0) {
      return { kept: false, why: "another_account" } satisfies Keeping;
    }
    const claim = yield* claimNetwork(row);
    if (!claim.held) {
      return { kept: false, why: "another_account" } satisfies Keeping;
    }
    const outcome = yield* Effect.gen(function* written() {
      const now = yield* keptUnder(row);
      if (!sameRecord(now.kept, atStart)) {
        return { kept: false, why: "changed" } satisfies Keeping;
      }
      const replaced = now.kept.pipe(
        Option.filter(
          (each) => each.login !== kept.login || each.network !== kept.network
        )
      );
      if (Option.isSome(replaced)) {
        // It may have come back since the sign-in started: a live login is never replaced.
        if (isLive(bridge, yield* loginsAt(bridge), replaced.value.login)) {
          return { kept: false, why: "live" } satisfies Keeping;
        }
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
    }).pipe(
      // A claim this call took for a name that kept nothing is let go again.
      Effect.tap((done) =>
        claim.fresh && !done.kept ? releaseNetwork(row) : Effect.void
      ),
      Effect.tapError(() => (claim.fresh ? releaseNetwork(row) : Effect.void))
    );
    return outcome;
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
      yield* releaseNetwork(row);
      return false;
    }
    const take = call(stateTake, { key: keyOf(row), scope: SCOPE }).pipe(
      Effect.mapError(() =>
        unavailable("iii's state did not forget the account; try again")
      ),
      Effect.andThen(releaseNetwork(row))
    );
    // Another of connect's names keeping the same login (the same person signed in twice, kept so
    // before one network kept one account): the login is that name's too, so only this name goes.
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

/**
 * Lets go of each network's claim whose name keeps no account here (left by a forget whose release
 * failed), unless a keep of that network is in progress here (`keepingIn`), which writes its name's
 * account right after taking the claim. How many were let go.
 */
export const releaseStaleClaims = (keepingIn: (service: string) => boolean) =>
  Effect.gen(function* releasing() {
    const { keys } = yield* call(stateKeys, { scope: NETWORKS }).pipe(
      Effect.mapError(notAnswering)
    );
    let released = 0;
    for (const service of keys) {
      const holder = Schema.decodeUnknownOption(Claim)(
        yield* call(stateGet, { key: service, scope: NETWORKS }).pipe(
          Effect.mapError(notAnswering)
        )
      );
      const kept = Option.isSome(holder)
        ? Option.isSome(
            (yield* keptUnder({ account: holder.value.account, service })).kept
          )
        : false;
      if (!kept && !keepingIn(service)) {
        yield* call(stateTake, { key: service, scope: NETWORKS }).pipe(
          Effect.mapError(notAnswering)
        );
        released += 1;
      }
    }
    return released;
  });
