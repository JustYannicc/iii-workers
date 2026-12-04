// Checking an account against its service: is the saved sign-in still good, and who is it. A
// revoked sign-in is found here before something needs it; an unreachable service changes nothing.
import { Clock, Effect, Option, Struct } from "effect";
import type { Duration } from "effect";

import {
  accountsOf,
  Announce,
  keyOf,
  now,
  originOf,
  saveAccount,
  services,
  setDefault,
  storedAccount,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { identityOf, send, sendAs } from "./api.ts";
import type { AccountStatus, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { settings } from "./settings.ts";
import { accountOf } from "./token-store.ts";

export type Checked = typeof AccountStatus.Type | "unreachable";

const noted = (record: AccountRecord, error: string, at: string) =>
  updateAccount(record, (current) => ({
    ...current,
    checked_at: at,
    last_error: error,
  }));

/** Ask the service who this account is. Renews the token on the way when it is due. */
export const checkAccount = Effect.fn("connect.check")(function* checkAccount(
  service: Service,
  record: AccountRecord
) {
  if (record.status === "needs_sign_in") {
    return "needs_sign_in";
  }
  const answer = yield* sendAs(service, record, {
    method: "GET",
    path: service.identity.path,
  }).pipe(Effect.result);
  const at = yield* now;
  if (answer._tag === "Failure") {
    const { failure } = answer;
    if (failure._tag === "SignInRequired") {
      return "needs_sign_in";
    }
    yield* noted(record, failure.message, at);
    return "unreachable";
  }
  const { status } = answer.success;
  if (status === 403) {
    yield* (yield* Credentials).broken(
      service,
      record,
      `${service.name} says this sign-in is no longer allowed to read the account.`
    );
    return "needs_sign_in";
  }
  if (status !== 200) {
    yield* noted(record, `${service.name} answered HTTP ${status}`, at);
    return "unreachable";
  }
  yield* updateAccount(record, (current) => ({
    ...Struct.omit(current, ["last_error"]),
    checked_at: at,
  }));
  return "connected";
});

/** The record a stored sign-in is tried with: the account as it was, or a new one. */
const trialOf = (
  service: Service,
  account: string,
  clientId: string,
  known: AccountRecord | undefined,
  at: string
): AccountRecord => ({
  ...(known === undefined
    ? {
        connected_at: at,
        identity: { id: "", name: "" },
        scopes: service.auth.scopes,
      }
    : Struct.omit(known, ["reason", "last_error"])),
  account,
  client_id: clientId,
  // An account keeps the address it signed in for; only one made here takes today's.
  origin: known?.origin ?? originOf(service.api.base_url),
  service: service.id,
  status: "connected",
});

// The same rules as at sign-in: an account keeps its person, and a person has one account.
const belongs = (
  person: string,
  account: string,
  known: AccountRecord | undefined,
  all: readonly AccountRecord[]
): boolean =>
  (known === undefined || known.identity.id === person) &&
  !all.some(
    (record) => record.account !== account && record.identity.id === person
  );

// Names being tried right now. Connect's own writes raise change notices too, so several can
// arrive for one name; one trial at a time is enough.
const trying = new Set<string>();

/**
 * A sign-in appeared or changed in the store, and its account is not working: it waits for a
 * person, or the engine has no record of it at all, as after its records were lost and the
 * sign-ins were put back from a copy. The stored sign-in is tried without touching any record.
 * Only if the service accepts it and says who it is, and nobody changed the account in the
 * meantime, is the account connected again, or made.
 */
export const recover = Effect.fn("connect.recover")(function* recover(
  name: string,
  settle: Duration.Input = "2 seconds"
) {
  const owner = accountOf(name);
  if (owner === undefined || trying.has(name)) {
    return;
  }
  trying.add(name);
  yield* Effect.gen(function* attempt() {
    // A sign-in page saves the sign-in a moment before its account: let it finish first.
    yield* Effect.sleep(settle);
    const service = yield* services.get(owner.service);
    if (Option.isNone(service)) {
      return;
    }
    const { account } = owner;
    const all = yield* accountsOf(service.value.id);
    const known = all.find((record) => record.account === account);
    if (known?.status === "connected") {
      return;
    }
    const credentials = yield* Credentials;
    // An account nobody has a record of can be made only from a sign-in that names its client.
    const stored = yield* credentials
      .stored(service.value.id, account)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const clientId =
      known?.client_id ?? Option.getOrUndefined(stored)?.clientId;
    if (Option.isNone(stored) || clientId === undefined) {
      return;
    }
    const at = yield* now;
    const trial = trialOf(service.value, account, clientId, known, at);
    const answer = yield* credentials.trial(service.value, trial).pipe(
      Effect.flatMap((token) =>
        send(service.value, token, {
          method: "GET",
          path: service.value.identity.path,
        })
      ),
      Effect.option
    );
    const identity = answer.pipe(
      Option.filter(({ status }) => status === 200),
      Option.flatMap(({ body }) =>
        Option.fromNullishOr(identityOf(service.value, body))
      ),
      Option.filter((who) => belongs(who.id, account, known, all))
    );
    // The account as it is now: anything but what was found at the start is someone else's
    // doing (a sign-in finished, a removal, a rename), and theirs stands.
    const current = yield* storedAccount(trial);
    const untouched =
      known === undefined
        ? Option.isNone(current)
        : Option.isSome(current) && current.value.status === "needs_sign_in";
    if (Option.isNone(identity) || !untouched) {
      return;
    }
    yield* saveAccount({
      ...trial,
      checked_at: at,
      identity: identity.value,
    });
    if (all.length === 0) {
      yield* setDefault(service.value.id, account);
    }
    yield* Effect.logInfo(
      `${service.value.id} (${account}) works with the sign-in now in the store`
    );
    yield* (yield* Announce).send({
      account,
      at,
      message: `${service.value.name} (${account}) is connected.`,
      service: service.value.id,
      status: "connected",
    });
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        trying.delete(name);
      })
    )
  );
});

/** Check every connected account that is due, or all of them with `force`. */
export const checkAll = Effect.fn("connect.checkAll")(function* checkAll(
  force: boolean
) {
  const { check_every_hours: hours } = yield* settings.get;
  const at = yield* Clock.currentTimeMillis;
  const due = (record: AccountRecord) =>
    force ||
    record.checked_at === undefined ||
    at - Date.parse(record.checked_at) >= hours * 3_600_000;
  const [known, records] = yield* Effect.all([services.list, accountsOf()], {
    concurrency: "unbounded",
  });
  const byId = new Map(known.map((service) => [service.id, service]));
  // A few at a time: each account has its own lock, so no renewal runs twice.
  const results = yield* Effect.forEach(
    records.filter((record) => record.status === "connected" && due(record)),
    (record) => {
      const service = byId.get(record.service);
      return (
        service === undefined
          ? Effect.succeed<Checked>("unreachable")
          : checkAccount(service, record)
      ).pipe(
        Effect.map(
          (result) => [keyOf(record.service, record.account), result] as const
        )
      );
    },
    { concurrency: 4 }
  );
  const named = (wanted: Checked) =>
    results.filter(([, result]) => result === wanted).map(([name]) => name);
  return {
    checked: named("connected"),
    needs_sign_in: named("needs_sign_in"),
    unreachable: named("unreachable"),
  };
});
