// Account reads join the two stores only for the answer. A worker's sign-in never becomes
// a grant, and a rename or removal is visible on the next read.
import { Clock, Effect, Option, Schema } from "effect";

import {
  accountChoices,
  accountListing,
  accountOrder,
  accountsOf,
  callNames,
  chosenDefault,
  defaultFrom,
  everyAccountOf,
  findAccount,
  findAccountById,
  findService,
  findSuite,
  keyOf,
  missingAccount,
  publicAccount,
  publicAccounts,
  services,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import {
  AccountLabel,
  AccountsUnreadable,
  ExactAccountRefused,
} from "./contracts.ts";
import type { Account, StepAccountRow } from "./contracts.ts";
import { numberedName } from "./display-name.ts";
import { stepEnds } from "./ends.ts";
import { stepAccountNotFound } from "./failures.ts";
import { fromSaying, knowService, nameOf, say, sayingOf } from "./said.ts";
import {
  accountsOfStep,
  findStepService,
  stepAccounts,
  stepServices,
} from "./steps-records.ts";
import type { StepAccount, StepService } from "./steps-records.ts";
import { websitesOf } from "./web-links.ts";

// A title or label can itself repeat the login. Never use the steps page's identity fallback.
const repeatsLogin = (name: string, login: string) => {
  if (name === login || (login.length >= 7 && name.includes(login))) {
    return true;
  }
  const digits = login.replaceAll(/\D/gu, "");
  return digits.length >= 7 && name.replaceAll(/\D/gu, "").includes(digits);
};

const publicName = ({ account, title, identity }: StepAccount) =>
  [title, account].find(
    (name) =>
      name !== undefined &&
      name !== "" &&
      !repeatsLogin(name, identity.id) &&
      !repeatsLogin(name, identity.name)
  );

const rowOf = (
  record: StepAccount,
  peers: readonly StepAccount[],
  service: StepService,
  at: number
) => {
  const row = {
    account: record.account,
    display_name: numberedName(record, peers, service.name, publicName),
    service: record.service,
    status: record.status,
  } satisfies StepAccountRow;
  const ends = stepEnds(record, at);
  if (record.reason === undefined) {
    return ends === undefined ? row : { ...row, ends };
  }
  knowService(service);
  const said = fromSaying(record.reason);
  return { ...row, reason: { key: sayingOf(said).id, text: said.text } };
};

// Ordinary lists filter by the stored id. Only a member sharing a worker-driven
// sign-in needs both stores under its suite, just as get does.
const listFilter = Effect.fnUntraced(function* listFilter(
  id: string | undefined,
  active: ReadonlySet<string>
) {
  if (id === undefined || active.has(id)) {
    return id;
  }
  const member = yield* services.get(id);
  const suite = Option.isSome(member) ? suiteOf(member.value) : id;
  return active.has(suite) ? suite : id;
});

const isLabel = Schema.is(AccountLabel);

export const listingWithSteps = Effect.gen(function* listingWithSteps() {
  return yield* Effect.all(
    {
      ordinary: accountListing,
      registered: stepServices.list,
      records: stepAccounts.list,
    },
    { concurrency: "unbounded" }
  );
});

export const accountsIncludingSteps = Effect.fnUntraced(function* listing(
  id?: string,
  snapshot?: Effect.Success<typeof listingWithSteps>
) {
  const {
    ordinary: source,
    registered,
    records,
  } = snapshot ?? (yield* listingWithSteps);
  const active = new Set(registered.map((step) => step.id));
  const service = yield* listFilter(id, active);
  const byService = Map.groupBy(
    records.filter(
      (row) =>
        active.has(row.service) &&
        (service === undefined || row.service === service)
    ),
    (record) => record.service
  );
  const ordinary = yield* publicAccounts(service, byService, source);
  const at = yield* Clock.currentTimeMillis;
  const rows = new Map<string, Account | StepAccountRow>(
    ordinary.map((row) => [keyOf(row.service, row.account), row])
  );
  for (const step of registered) {
    const peers = byService.get(step.id) ?? [];
    for (const record of peers) {
      // Older labels still count for defaults and numbered names, even when the list can't encode them.
      if (isLabel(record.account)) {
        rows.set(
          keyOf(step.id, record.account),
          rowOf(record, peers, step, at)
        );
      }
    }
  }
  return [...rows.values()].toSorted(accountOrder);
});

/** An ordinary account as `connect::accounts::get` answers it: only this carries its stable id. */
const readable = Effect.fnUntraced(function* readable(
  record: AccountRecord,
  service: string
) {
  const shown = yield* publicAccount(record);
  return record.account_id === undefined
    ? shown
    : {
        ...shown,
        account_id: record.account_id,
        ...(yield* websitesOf(service, record)),
      };
});

const getRegular = Effect.fnUntraced(function* regular(
  suite: string,
  account: string | undefined,
  service: string
) {
  return yield* readable(yield* findAccount(suite, account, service), service);
});

/** The account with this id, for a caller that names none. Worker-driven accounts have no id. */
export const accountByIdForRead = Effect.fnUntraced(function* gettingById(
  id: string,
  accountId: string
) {
  const { service, suite } = yield* findSuite(id);
  const record = yield* findAccountById(suite, accountId);
  if (Option.isSome(record)) {
    return yield* readable(record.value, service.id);
  }
  // A worker deletes what it keeps of an account that is gone, so "none has it" is said only when
  // every record of the suite was read and none carries the id.
  const all = yield* everyAccountOf(suite);
  const gone =
    Option.isSome(all) &&
    !all.value.some(({ account_id }) => account_id === accountId);
  return yield* gone ? new ExactAccountRefused() : new AccountsUnreadable();
});

export const accountForRead = Effect.fnUntraced(function* getting(input: {
  readonly service: string;
  readonly account?: string;
}) {
  const direct = yield* findStepService(input.service);
  const { service, suite } = Option.isSome(direct)
    ? { service: direct.value, suite: direct.value.id }
    : yield* findSuite(input.service);
  const found =
    suite === input.service ? direct : yield* findStepService(suite);
  if (Option.isNone(found)) {
    const named = yield* findService(input.service);
    return yield* getRegular(suiteOf(named), input.account, named.id);
  }

  const [peers, ordinary, chosen] = yield* Effect.all(
    [accountsOfStep(suite), accountsOf(suite), chosenDefault(suite)],
    { concurrency: "unbounded" }
  );
  const choices = accountChoices(ordinary, peers);
  const fallback = Option.getOrUndefined(defaultFrom(chosen, choices))?.account;
  const account = input.account ?? fallback;
  const named = peers.find((row) => row.account === account);
  // Older labels still count when choosing a default, but cannot be returned or offered.
  if (named !== undefined && isLabel(named.account)) {
    return rowOf(named, peers, found.value, yield* Clock.currentTimeMillis);
  }
  if (
    account !== undefined &&
    ordinary.some((row) => row.account === account || row.title === account)
  ) {
    // A removal between the listing and the read still needs the suite's missing-account reply.
    const row = yield* getRegular(suite, account, service.id).pipe(
      Effect.map(Option.some),
      Effect.catchTag("AccountNotFound", () => Effect.succeed(Option.none()))
    );
    if (Option.isSome(row)) {
      return { ...row.value, default: row.value.account === fallback };
    }
  }
  const available = [
    ...new Set([
      ...(yield* callNames(suite, ordinary)),
      ...peers.map((row) => row.account),
    ]),
  ]
    .filter(isLabel)
    .toSorted((a, b) => a.localeCompare(b));
  if (Option.isNone(direct)) {
    return yield* missingAccount(suite, input.account, service.id, available);
  }
  knowService(found.value);
  return yield* stepAccountNotFound(
    input,
    available,
    say("declared.start-in-console", { service: nameOf(found.value) })
  );
});
