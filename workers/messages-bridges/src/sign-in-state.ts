// Which bridge login each of connect's accounts is, kept in iii's state when a sign-in finishes, so
// `forget` can log that login out when the person removes the account. Network and login id only:
// the session itself stays in the bridge's database.
import { StepUnavailable } from "connect/worker-steps";
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateList, stateSet, stateTake } from "iii-effect/state";

import { cancelLogin, logout } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";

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

const Kept = Schema.Struct({ login: Schema.String, network: Schema.String });

const unavailable = (reason: string) =>
  new StepUnavailable({ reason: reason.slice(0, 300) });

/** Keeps which login an account is. */
export const keepAccount = (row: Row, kept: typeof Kept.Type) =>
  call(stateSet, { key: keyOf(row), scope: SCOPE, value: kept }).pipe(
    Effect.mapError(() =>
      unavailable("iii's state did not keep the new account; sign in again")
    )
  );

/**
 * Logs an account's login out at its bridge and forgets which login it was; false when nothing
 * was kept for it, the bridge no longer had that login, or another account still keeps it (then
 * only this account's name is forgotten).
 */
export const forgetAccount = (row: Row) =>
  Effect.gen(function* forgetting() {
    const raw = yield* call(stateGet, { key: keyOf(row), scope: SCOPE }).pipe(
      Effect.mapError(() =>
        unavailable("iii's state did not answer; try again")
      )
    );
    const kept = Schema.decodeUnknownOption(Kept)(raw);
    if (Option.isNone(kept)) {
      return false;
    }
    // Another of connect's names keeping the same login (the same person signed in twice): the
    // login is that account's too, so only this name goes.
    const all = yield* call(stateList, { scope: SCOPE }).pipe(
      Effect.mapError(() =>
        unavailable("iii's state did not answer; try again")
      )
    );
    const sharing = all.filter((value) =>
      Option.exists(
        Schema.decodeUnknownOption(Kept)(value),
        (each) =>
          each.login === kept.value.login && each.network === kept.value.network
      )
    );
    if (sharing.length > 1) {
      yield* call(stateTake, { key: keyOf(row), scope: SCOPE }).pipe(
        Effect.mapError(() =>
          unavailable("iii's state did not forget the account; try again")
        )
      );
      return false;
    }
    const { bridges } = yield* Machine;
    const bridge = bridges.find((each) => each.network === kept.value.network);
    if (bridge === undefined) {
      return yield* unavailable(
        `no ${kept.value.network} bridge is named in MESSAGES_BRIDGES_NETWORKS, so its login cannot be logged out`
      );
    }
    const loggedOut = yield* logout(bridge, kept.value.login).pipe(
      Effect.as(true),
      Effect.catchTag("Refused", () => Effect.succeed(false)),
      Effect.mapError((failed) => unavailable(failed.reason))
    );
    yield* call(stateTake, { key: keyOf(row), scope: SCOPE }).pipe(
      Effect.mapError(() =>
        unavailable("iii's state did not forget the account; try again")
      )
    );
    return loggedOut;
  });

/** Stops a login in progress at the bridge; one the bridge no longer has is stopped already. */
export const stopProcess = (bridge: Bridge, process: string) =>
  cancelLogin(bridge, process).pipe(
    Effect.asVoid,
    Effect.catchTag("Refused", () => Effect.void),
    Effect.mapError((failed) => unavailable(failed.reason))
  );
