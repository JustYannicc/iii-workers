// Account reads join the two stores only for the answer. A worker's sign-in never becomes
// a grant, and a rename or removal is visible on the next read.
import { Effect, Option } from "effect";

import {
  accountOrder,
  accountsOf,
  findAccount,
  findService,
  keyOf,
  publicAccount,
  publicAccounts,
  publicUrl,
  signInUrl,
  suiteOf,
} from "./accounts.ts";
import { AccountNotFound } from "./contracts.ts";
import type { Account, StepAccountRow } from "./contracts.ts";
import { fromSaying, knowService, sayingOf } from "./said.ts";
import {
  accountsOfStep,
  findStepService,
  stepAccounts,
  stepDisplayName,
  stepServices,
} from "./steps-records.ts";
import type { StepAccount, StepService } from "./steps-records.ts";
import { websitesOf } from "./web-links.ts";

const rowOf = (
  record: StepAccount,
  peers: readonly StepAccount[],
  service: StepService
) => {
  const row = {
    account: record.account,
    display_name: stepDisplayName(record, peers, service),
    identity: { id: record.identity.id, name: record.identity.name },
    service: record.service,
    status: record.status,
  } satisfies StepAccountRow;
  if (record.reason === undefined) {
    return row;
  }
  knowService(service);
  const said = fromSaying(record.reason);
  return { ...row, reason: { key: sayingOf(said).id, text: said.text } };
};

export const accountsIncludingSteps = Effect.fnUntraced(function* listing(
  service?: string
) {
  const [ordinary, registered, records] = yield* Effect.all(
    [publicAccounts(service), stepServices.list, stepAccounts.list],
    { concurrency: "unbounded" }
  );
  const rows = new Map<string, Account | StepAccountRow>(
    ordinary.map((row) => [keyOf(row.service, row.account), row])
  );
  // Only a registered worker_steps service can replace a row with the same label.
  const byService = Map.groupBy(records, (record) => record.service);
  for (const step of registered) {
    if (service !== undefined && step.id !== service) {
      continue;
    }
    const peers = byService.get(step.id) ?? [];
    for (const record of peers) {
      rows.set(keyOf(step.id, record.account), rowOf(record, peers, step));
    }
  }
  return [...rows.values()].toSorted(accountOrder);
});

/** Only a get of a regular account carries its stable id. */
const getRegular = Effect.fnUntraced(function* regular(
  suite: string,
  account: string | undefined,
  service: string
) {
  const record = yield* findAccount(suite, account, service);
  const shown = yield* publicAccount(record);
  return record.account_id === undefined
    ? shown
    : {
        ...shown,
        account_id: record.account_id,
        ...(yield* websitesOf(service, record)),
      };
});

export const accountForRead = Effect.fnUntraced(function* getting(input: {
  readonly service: string;
  readonly account?: string;
}) {
  const found = yield* findStepService(input.service);
  if (Option.isNone(found)) {
    const service = yield* findService(input.service);
    return yield* getRegular(suiteOf(service), input.account, service.id);
  }

  const peers = yield* accountsOfStep(input.service);
  const named = peers.find((row) => row.account === input.account);
  if (named !== undefined) {
    return rowOf(named, peers, found.value);
  }
  // A label left only in the other store is still listed. Count shared labels once
  // when deciding whether an unnamed call has just one choice.
  const ordinary = yield* accountsOf(input.service);
  const labels = new Set([...peers, ...ordinary].map((row) => row.account));
  const [only] = peers;
  if (input.account === undefined && labels.size === 1 && only !== undefined) {
    return rowOf(only, peers, found.value);
  }
  if (
    peers.length === 0 ||
    (input.account !== undefined && labels.has(input.account))
  ) {
    return yield* getRegular(input.service, input.account, input.service);
  }
  return yield* new AccountNotFound({
    ...input,
    available: [...labels].toSorted((a, b) => a.localeCompare(b)),
    sign_in_url: signInUrl(yield* publicUrl, input.service),
  });
});
