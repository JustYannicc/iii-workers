// A website keeps the app's id, never a copy of its name or sign-in. A website's name
// stays the one its keeper uses, even when the app account is renamed.
import { Effect, Option, Semaphore } from "effect";

import {
  accountsOf,
  findAccount,
  onOf,
  services,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { signInFailed, unavailable } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";
import { ownerOf } from "./service-owners.ts";

// One Connect handles these routes. Keep the check and creation of a link together
// with respect to a concurrent removal or rename of either account.
const lock = Semaphore.makeUnsafe(1);
export const changingLinks = Semaphore.withPermits(lock, 1);

const mismatch = () => signInFailed("service", say("web-sign-in.wrong-app"));

const sameOwner = Effect.fnUntraced(function* sameOwner(a: string, b: string) {
  const owner = yield* ownerOf(a);
  return (
    Option.isSome(owner) && Option.contains(yield* ownerOf(b), owner.value)
  );
});

const appOf = Effect.fnUntraced(function* appOf(web: Service) {
  const id = web.connecting?.part_of;
  if (id === undefined) {
    return;
  }
  const app = yield* services.get(id);
  if (
    Option.isNone(app) ||
    app.value.auth.type === "web_session" ||
    suiteOf(app.value) === suiteOf(web) ||
    !(yield* sameOwner(web.id, id))
  ) {
    return yield* mismatch();
  }
  return app.value;
});

const linked = (web: AccountRecord, service: string, app: AccountRecord) =>
  web.web_app?.service === service && web.web_app.account_id === app.account_id;

export const appChoices = Effect.fnUntraced(function* appChoices(web: Service) {
  const app = yield* appOf(web);
  if (app === undefined) {
    return {};
  }
  const websites = yield* accountsOf(suiteOf(web));
  const accounts = yield* accountsOf(suiteOf(app));
  const apps = accounts
    .filter(
      (record) =>
        record.status === "connected" && Object.hasOwn(onOf(record), app.id)
    )
    .map((record) => {
      const website = websites.find((row) =>
        linked(row, app.id, record)
      )?.account;
      return website === undefined
        ? { account: record.account }
        : { account: record.account, website };
    });
  return { apps };
});

export const linkFor = Effect.fnUntraced(function* linkFor(
  web: Service,
  account: string,
  chosen?: string
) {
  const app = yield* appOf(web);
  if (app === undefined) {
    if (chosen !== undefined) {
      return yield* mismatch();
    }
    return;
  }
  const websites = yield* accountsOf(suiteOf(web));
  const existing = websites.find((row) => row.account === account);
  if (existing !== undefined && existing.web_app?.service !== app.id) {
    return yield* mismatch();
  }
  const name =
    existing === undefined
      ? (chosen ?? account)
      : (yield* accountsOf(suiteOf(app))).find((row) =>
          linked(existing, app.id, row)
        )?.account;
  if (name === undefined || (chosen !== undefined && chosen !== name)) {
    return yield* mismatch();
  }
  const missing = () =>
    signInFailed(
      "service",
      say("web-sign-in.no-app", { suite: suiteNameOf(web) })
    );
  const record = yield* findAccount(suiteOf(app), name, app.id).pipe(
    Effect.mapError(missing)
  );
  if (
    record.account_id === undefined ||
    record.status !== "connected" ||
    !Object.hasOwn(onOf(record), app.id)
  ) {
    return yield* missing();
  }
  if (
    (existing !== undefined && !linked(existing, app.id, record)) ||
    websites.some(
      (row) => row.account !== account && linked(row, app.id, record)
    )
  ) {
    return yield* mismatch();
  }
  return { service: app.id, account_id: record.account_id };
});

export const requireUnlinked = Effect.fnUntraced(function* requireUnlinked(
  record: AccountRecord
) {
  if (
    record.account_id !== undefined &&
    (yield* accountsOf()).some(
      (row) => row.web_app?.account_id === record.account_id
    )
  ) {
    return yield* unavailable(record.service, say("web-sign-in.linked"));
  }
});

export const websitesOf = Effect.fnUntraced(function* websitesOf(
  app: Service,
  record: AccountRecord
) {
  if (record.account_id === undefined || !Object.hasOwn(onOf(record), app.id)) {
    return {};
  }
  const children = (yield* services.list).filter(
    (web) =>
      web.auth.type === "web_session" && web.connecting?.part_of === app.id
  );
  if (children.length === 0) {
    return {};
  }
  const accounts = yield* accountsOf();
  const pairs = new Map<string, string>();
  for (const web of children) {
    const matches = accounts.filter(
      (row) => row.service === suiteOf(web) && linked(row, app.id, record)
    );
    const [only] = matches;
    if (
      matches.length === 1 &&
      only?.status === "connected" &&
      only.web_pending !== true &&
      (yield* sameOwner(web.id, app.id))
    ) {
      pairs.set(web.id, only.account);
    }
  }
  return pairs.size === 0 ? {} : { web_accounts: Object.fromEntries(pairs) };
});
