// A website keeps the app's id, never a copy of its name or sign-in. A website's name
// is the one its keeper uses, whatever title either account has.
import { Effect, Option, Semaphore } from "effect";

import {
  accountsOf,
  findAccount,
  suiteOfAccounts,
  isTitle,
  namedAccount,
  namesTaken,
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
// with respect to a concurrent removal of either account.
const locks = new Map<string, Semaphore.Semaphore>();
const lockOf = (suite: string) => {
  const lock = locks.get(suite) ?? Semaphore.makeUnsafe(1);
  locks.set(suite, lock);
  return lock;
};

// A tab can take time to open. Only serialize the suites this change can touch.
export const changingLinks = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  service: Service
) =>
  Effect.gen(function* change() {
    const suites = new Set([suiteOf(service)]);
    const id = service.connecting?.part_of;
    if (service.auth.type === "web_session" && id !== undefined) {
      const parent = yield* services.get(id);
      if (Option.isSome(parent)) {
        suites.add(suiteOf(parent.value));
      }
    }
    let guarded = effect;
    for (const suite of [...suites].toSorted()) {
      guarded = lockOf(suite).withPermit(guarded);
    }
    return yield* guarded;
  });

export const changingAccount =
  (id: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(suiteOfAccounts(id), ({ service }) =>
      changingLinks(effect, service)
    );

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

/**
 * The stored name of the app account a name leads to; one that leads nowhere is left as it is. None
 * when no app account was named.
 */
export const appNamed = Effect.fnUntraced(function* appNamed(
  web: Service,
  name: string | undefined
) {
  if (name === undefined) {
    return;
  }
  const app = yield* appOf(web);
  if (app === undefined) {
    return name;
  }
  const found = yield* namedAccount(suiteOf(app), name);
  return Option.isSome(found) ? found.value.account : name;
});

const linked = (web: AccountRecord, service: string, app: AccountRecord) =>
  web.web_app?.service === service && web.web_app.account_id === app.account_id;

/** The app account each website account belongs to by its link, by `service/account` of the website. */
export const appAccounts = Effect.fnUntraced(function* appAccounts() {
  const accounts = yield* accountsOf();
  const known = yield* services.list;
  const websites = known.filter(({ auth }) => auth.type === "web_session");
  const byId = new Map(
    accounts.flatMap(({ account, account_id: id }) =>
      id === undefined ? [] : [[id, account] as const]
    )
  );
  return new Map(
    accounts.flatMap(({ account, service, web_app: app }) => {
      // As linkFor reads it: a link to an app the website no longer belongs to ties nothing.
      const belongs = websites.some(
        (web) =>
          suiteOf(web) === service && web.connecting?.part_of === app?.service
      );
      const label = app && belongs ? byId.get(app.account_id) : undefined;
      return label === undefined
        ? []
        : [[`${service}/${account}`, label] as const];
    })
  );
});

export const appChoices = Effect.fnUntraced(function* appChoices(web: Service) {
  const app = yield* appOf(web);
  if (app === undefined) {
    return {};
  }
  const websites = yield* accountsOf(suiteOf(web));
  const accounts = yield* accountsOf(suiteOf(app));
  const apps: { account: string; website?: string }[] = [];
  for (const record of accounts) {
    if (!Object.hasOwn(onOf(record), app.id)) {
      continue;
    }
    const website = websites.find((row) =>
      linked(row, app.id, record)
    )?.account;
    if (website !== undefined) {
      apps.push({ account: record.account, website });
    } else if (record.status === "connected") {
      apps.push({ account: record.account });
    }
  }
  return { apps };
});

// A new app under a name an earlier app's website has gets a distinct website. Never redirect an
// explicitly named reconnect.
export const websiteName = Effect.fnUntraced(function* websiteName(
  web: Service,
  chosen: string
) {
  const app = yield* appOf(web);
  if (app === undefined) {
    return yield* mismatch();
  }
  const websites = yield* accountsOf(suiteOf(web));
  const record = (yield* accountsOf(suiteOf(app))).find(
    (row) => row.account === chosen
  );
  if (record === undefined) {
    return chosen;
  }
  const existing = websites.find((row) => linked(row, app.id, record));
  if (existing !== undefined) {
    return existing.account;
  }
  const taken = websites.find((row) => row.account === chosen);
  // The person calls another website account that: a new one gets a name of its own.
  const titled = taken === undefined && (yield* isTitle(suiteOf(web), chosen));
  if (taken?.web_app === undefined && !titled) {
    return chosen;
  }
  const names = new Set(yield* namesTaken(suiteOf(web)));
  for (let index = 2; index <= names.size + 1; index += 1) {
    const suffix = `-${index}`;
    const free = chosen.slice(0, 32 - suffix.length) + suffix;
    if (!names.has(free)) {
      return free;
    }
  }
  return yield* mismatch();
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
  if (existing === undefined && chosen === undefined) {
    return yield* signInFailed("site", say("web-sign-in.choose-app"));
  }
  if (existing !== undefined && existing.web_app?.service !== app.id) {
    return yield* mismatch();
  }
  const name =
    existing === undefined
      ? chosen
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
    (existing === undefined && record.status !== "connected") ||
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
  appId: string,
  record: AccountRecord
) {
  if (record.account_id === undefined || !Object.hasOwn(onOf(record), appId)) {
    return {};
  }
  const children = (yield* services.list).filter(
    (web) =>
      web.auth.type === "web_session" && web.connecting?.part_of === appId
  );
  if (children.length === 0) {
    return {};
  }
  const accounts = yield* accountsOf();
  const pairs = new Map<string, string>();
  for (const web of children) {
    const matches = accounts.filter(
      (row) => row.service === suiteOf(web) && linked(row, appId, record)
    );
    const [only] = matches;
    if (
      matches.length === 1 &&
      only?.status === "connected" &&
      only.web_pending === undefined &&
      (yield* sameOwner(web.id, appId))
    ) {
      pairs.set(web.id, only.account);
    }
  }
  return pairs.size === 0 ? {} : { web_accounts: Object.fromEntries(pairs) };
});
