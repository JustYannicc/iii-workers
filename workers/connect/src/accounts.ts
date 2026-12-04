/* oxlint-disable max-classes-per-file, no-redeclare -- two small services the account records depend on; a schema and its type share a name. */
// Services and accounts as records: which exist, which account a call means, and what changes
// when an account is connected or starts needing a person.
import { Clock, Context, Effect, Option, Schema, Struct } from "effect";
import type { IIIWorker } from "iii-effect";

import {
  Account,
  AccountLabel,
  AccountNotFound,
  Service,
  ServiceId,
  UnknownService,
} from "./contracts.ts";
import type { AccountEvent } from "./contracts.ts";
import { collection } from "./records.ts";

/** The address a person's browser reaches this engine's http worker at, without a trailing slash. */
export class PublicUrl extends Context.Service<
  PublicUrl,
  { readonly get: Effect.Effect<string> }
>()("signalbox-connect/PublicUrl") {}

/** Tells the rest of the engine that an account changed (`connect::accounts::on-changed`). */
export class Announce extends Context.Service<
  Announce,
  { readonly send: (event: AccountEvent) => Effect.Effect<void> }
>()("signalbox-connect/Announce") {}

/** What the account functions below need. */
export type AccountsEnv = IIIWorker | PublicUrl | Announce;

/** The address a person's browser reaches this engine at. */
export const publicUrl = PublicUrl.use((url) => url.get);

/**
 * An account as connect keeps it: what anyone may see, plus the OAuth client its grant belongs
 * to and the API origin it signed in for, the only place its token is sent.
 */
export const AccountRecord = Schema.Struct({
  ...Struct.omit(Account.fields, ["default", "sign_in_url"]),
  client_id: Schema.String,
  origin: Schema.String,
});
export type AccountRecord = typeof AccountRecord.Type;

export const services = collection("connect.services", Service);
const accounts = collection("connect.accounts", AccountRecord);
const defaults = collection(
  "connect.defaults",
  Schema.Struct({ account: AccountLabel, service: ServiceId })
);

export const keyOf = (service: string, account: string) =>
  `${service}:${account}`;

export const now = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString())
);

/** The link that signs one account in, or, with no account, the page's section for the service. */
export const signInUrl = (base: string, service: string, account?: string) => {
  if (account === undefined) {
    return `${base}/connect#${service}`;
  }
  const url = new URL(`${base}/connect/start`);
  url.searchParams.set("service", service);
  url.searchParams.set("account", account);
  return url.href;
};

/** The origin a service's tokens may be sent to. */
export const originOf = (baseUrl: string): string => new URL(baseUrl).origin;

export const findService = Effect.fnUntraced(function* findService(id: string) {
  const found = yield* services.get(id);
  if (Option.isSome(found)) {
    return found.value;
  }
  const known = yield* services.list;
  return yield* new UnknownService({
    known: known.map((service) => service.id),
    service: id,
  });
});

export const accountsOf = Effect.fnUntraced(function* accountsOf(
  service?: string
) {
  const all = yield* accounts.list;
  return all
    .filter((record) => service === undefined || record.service === service)
    .toSorted((a, b) =>
      keyOf(a.service, a.account).localeCompare(keyOf(b.service, b.account))
    );
});

/**
 * The account calls use when they name none: the one that was chosen, else the only one there
 * is. With several accounts and none chosen there is no default, and nothing is guessed.
 */
export const defaultFrom = (
  chosen: Option.Option<string>,
  records: readonly AccountRecord[]
): Option.Option<AccountRecord> => {
  const named = chosen.pipe(
    Option.flatMap((name) =>
      Option.fromNullishOr(records.find((record) => record.account === name))
    )
  );
  const [only] = records;
  return Option.isNone(named) && records.length === 1
    ? Option.fromNullishOr(only)
    : named;
};

const chosenDefault = (service: string) =>
  defaults
    .get(service)
    .pipe(
      Effect.map((saved) => saved.pipe(Option.map(({ account }) => account)))
    );

/** A service's accounts and which of them is the default, read together. */
const accountsAndDefault = Effect.fnUntraced(function* accountsAndDefault(
  service: string
) {
  const [chosen, records] = yield* Effect.all(
    [chosenDefault(service), accountsOf(service)],
    { concurrency: "unbounded" }
  );
  return { fallback: defaultFrom(chosen, records), records };
});

export const defaultOf = Effect.fnUntraced(function* defaultOf(
  service: string
) {
  const { fallback } = yield* accountsAndDefault(service);
  return fallback.pipe(Option.map((record) => record.account));
});

export const setDefault = (service: string, account: string) =>
  defaults.set(service, { account, service });

/** The account a call means: the one it names, else the service's default. */
export const findAccount = Effect.fnUntraced(function* findAccount(
  service: string,
  account: string | undefined
) {
  if (account !== undefined) {
    const named = yield* accounts.get(keyOf(service, account));
    if (Option.isSome(named)) {
      return named.value;
    }
  }
  const { fallback, records } = yield* accountsAndDefault(service);
  if (account === undefined && Option.isSome(fallback)) {
    return fallback.value;
  }
  return yield* new AccountNotFound({
    ...(account === undefined ? {} : { account }),
    available: records.map((record) => record.account),
    service,
    // With nothing connected yet, one click connects the first account as main.
    sign_in_url: signInUrl(
      yield* publicUrl,
      service,
      account ?? (records.length === 0 ? "main" : undefined)
    ),
  });
});

export const saveAccount = (record: AccountRecord) =>
  accounts.set(keyOf(record.service, record.account), record);

/** The stored record of an account, which may have changed or gone since a copy was read. */
export const storedAccount = (record: AccountRecord) =>
  accounts.get(keyOf(record.service, record.account));

/**
 * Change the stored record, starting from what is stored now rather than from a copy read
 * earlier. An account that was removed in the meantime stays removed.
 */
export const updateAccount = Effect.fnUntraced(function* updateAccount(
  record: AccountRecord,
  change: (current: AccountRecord) => AccountRecord
) {
  const stored = yield* storedAccount(record);
  if (Option.isSome(stored)) {
    const next = change(stored.value);
    if (JSON.stringify(next) !== JSON.stringify(stored.value)) {
      yield* saveAccount(next);
    }
  }
});

/** Drop a record that was only being tried out. */
export const forgetAccount = (record: AccountRecord) =>
  accounts.remove(keyOf(record.service, record.account));

/** Forget the account. Removing the default leaves the service without one: nothing is promoted. */
export const deleteAccount = Effect.fnUntraced(function* deleteAccount(
  record: AccountRecord
) {
  yield* accounts.remove(keyOf(record.service, record.account));
  if (Option.contains(yield* chosenDefault(record.service), record.account)) {
    yield* defaults.remove(record.service);
  }
});

const shown = (record: AccountRecord, base: string, isDefault: boolean) =>
  ({
    ...Struct.omit(record, ["client_id", "origin"]),
    default: isDefault,
    sign_in_url: signInUrl(base, record.service, record.account),
  }) satisfies Account;

/** One record as anyone may see it. */
export const publicAccount = Effect.fnUntraced(function* publicAccount(
  record: AccountRecord
) {
  const fallback = yield* defaultOf(record.service);
  return shown(
    record,
    yield* publicUrl,
    Option.contains(fallback, record.account)
  );
});

/** Every account, of one service or of all, as anyone may see them. */
export const publicAccounts = Effect.fnUntraced(function* publicAccounts(
  service?: string
) {
  const [base, records, chosen] = yield* Effect.all(
    [publicUrl, accountsOf(service), defaults.list],
    { concurrency: "unbounded" }
  );
  return records.map((record) => {
    const mine = records.filter((other) => other.service === record.service);
    const fallback = defaultFrom(
      Option.fromNullishOr(
        chosen.find((entry) => entry.service === record.service)?.account
      ),
      mine
    );
    return shown(
      record,
      base,
      Option.isSome(fallback) && fallback.value.account === record.account
    );
  });
});

/**
 * The account stopped working and only a person can fix it. Recorded once: the record says why
 * in words for a person (`reason`) and for whoever debugs it (`detail`), and the rest of the
 * engine is told so it can reach the person. An account that already waits is left as it is.
 */
export const needsSignIn = Effect.fnUntraced(function* needsSignIn(
  record: AccountRecord,
  serviceName: string,
  reason: string,
  detail?: string
) {
  const at = yield* now;
  const url = signInUrl(yield* publicUrl, record.service, record.account);
  const stored = yield* storedAccount(record);
  if (Option.isNone(stored) || stored.value.status === "needs_sign_in") {
    return url;
  }
  yield* saveAccount({
    ...Struct.omit(stored.value, ["last_error"]),
    checked_at: at,
    ...(detail === undefined ? {} : { last_error: detail }),
    reason,
    status: "needs_sign_in",
  });
  yield* (yield* Announce).send({
    account: record.account,
    at,
    message: `${serviceName} (${record.account}) needs you to sign in again. ${reason}`,
    reason,
    service: record.service,
    sign_in_url: url,
    status: "needs_sign_in",
  });
  return url;
});
