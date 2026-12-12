// The functions other workers and agents call. Each puts what it learns on its wide event: the
// service, the account by its name, the outcome. Never a token.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  Announce,
  defaultOf,
  deleteAccount,
  findAccount,
  findService,
  findSuite,
  forgetAccount,
  now,
  publicAccount,
  publicAccounts,
  publicUrl,
  saveAccount,
  serviceFor,
  setDefault,
  signInUrl,
  storedAccount,
  suiteName,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import { sendAs } from "./api.ts";
import { checkAccount as check, checkAll } from "./check.ts";
import {
  accountChanged,
  checkAccount,
  checkAccounts,
  getAccount,
  labelAccount,
  listAccounts,
  NameTaken,
  RequestRefused,
  removeAccount,
  renameAccount,
  request,
  setDefaultAccount,
  signIn,
} from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { deliverAll } from "./deliver.ts";
import { atSite } from "./sites.ts";

/** The service a call is for and the account of its suite it means, named on the wide event. */
const resolve = Effect.fnUntraced(function* resolve(input: {
  readonly service: string;
  readonly account?: string;
}) {
  const found = yield* findService(input.service);
  const record = yield* findAccount(suiteOf(found), input.account, found.id);
  const log = yield* EvlogLogger;
  log.set({ connect: { account: record.account, service: found.id } });
  // At the account's own address, for a service that has one per account.
  return { record, service: atSite(found, record.site) };
});

/**
 * The account a call about accounts means: of a suite, named by the suite or by any of its
 * services. Answers the suite and a service to name it by.
 */
const resolveAccount = Effect.fnUntraced(function* resolveAccount(input: {
  readonly service: string;
  readonly account?: string;
}) {
  const { service, suite } = yield* findSuite(input.service);
  const record = yield* findAccount(suite, input.account, service.id);
  const log = yield* EvlogLogger;
  log.set({ connect: { account: record.account, service: suite } });
  return { name: suiteName(service), record, service, suite };
});

export const listAccountsLive = implement(listAccounts, (input) =>
  Effect.gen(function* listAccountsHandler() {
    const log = yield* EvlogLogger;
    const records = yield* publicAccounts(input.service);
    const wanted = records.filter(
      (record) =>
        input.needs_person !== true || record.status === "needs_sign_in"
    );
    log.set({ connect: { accounts: wanted.length, service: input.service } });
    return { accounts: wanted };
  })
);

export const signInLive = implement(signIn, (input) =>
  Effect.gen(function* signInHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const account = yield* accountFor(suiteOf(service), input.account);
    log.set({ connect: { account, service: service.id } });
    return {
      account,
      service: service.id,
      url: signInUrl(yield* publicUrl, service.id, account, input.site),
    };
  })
);

export const checkAccountLive = implement(checkAccount, (input) =>
  Effect.gen(function* checkAccountHandler() {
    const log = yield* EvlogLogger;
    const { record, suite } = yield* resolveAccount(input);
    const service = yield* serviceFor(record);
    if (Option.isSome(service)) {
      log.set({ connect: { result: yield* check(service.value, record) } });
    }
    return yield* publicAccount(yield* findAccount(suite, record.account));
  })
);

export const checkAccountsLive = implement(checkAccounts, (input) =>
  Effect.gen(function* checkAccountsHandler() {
    const log = yield* EvlogLogger;
    const result = yield* checkAll(input.force === true);
    // Stock workers read their credential themselves: keep each delivered one current.
    yield* deliverAll();
    log.set({ connect: result });
    return result;
  })
);

export const setDefaultAccountLive = implement(setDefaultAccount, (input) =>
  Effect.gen(function* setDefaultHandler() {
    const { record, suite } = yield* resolveAccount(input);
    yield* setDefault(suite, record.account);
    return { account: record.account, service: suite };
  })
);

export const labelAccountLive = implement(labelAccount, (input) =>
  Effect.gen(function* labelAccountHandler() {
    const { record, suite } = yield* resolveAccount(input);
    const labels = [...new Set(input.labels)].toSorted();
    yield* updateAccount(record, (current) => ({ ...current, labels }));
    const log = yield* EvlogLogger;
    log.set({ connect: { labels } });
    return yield* publicAccount(yield* findAccount(suite, record.account));
  })
);

const removed = Effect.fnUntraced(function* removed(
  name: string,
  suite: string,
  account: string
) {
  yield* (yield* Announce).send({
    account,
    at: yield* now,
    message: `${name} (${account}) was removed.`,
    service: suite,
    status: "removed",
  });
});

export const removeAccountLive = implement(removeAccount, (input) =>
  Effect.gen(function* removeAccountHandler() {
    const { name, record, suite } = yield* resolveAccount(input);
    // The record goes first: an account without a saved sign-in asks for a new one, while a
    // saved sign-in without an account would be a token nothing lists. A key the account
    // pointed at is the person's and stays where it is.
    yield* deleteAccount(record);
    yield* (yield* Credentials)
      .forget(suite, record.account)
      .pipe(
        Effect.catchTag("ServiceUnavailable", ({ reason }) =>
          Effect.logWarning(`its saved sign-in was not deleted: ${reason}`)
        )
      );
    // What it delivered to another worker is taken back now, not at the next scheduled check.
    yield* deliverAll().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "its deliveries were not taken back yet; the next check does",
          cause
        )
      )
    );
    yield* removed(name, suite, record.account);
    return { account: record.account, service: suite };
  })
);

export const renameAccountLive = implement(renameAccount, (input) =>
  Effect.gen(function* renameAccountHandler() {
    const log = yield* EvlogLogger;
    const { name, record, service, suite } = yield* resolveAccount(input);
    log.set({ connect: { to: input.to } });
    if (input.to === record.account) {
      return { account: record.account, service: suite };
    }
    const taken = yield* storedAccount({ account: input.to, service: suite });
    if (Option.isSome(taken)) {
      return yield* new NameTaken({ account: input.to, service: suite });
    }
    const wasDefault = Option.contains(yield* defaultOf(suite), record.account);
    // The sign-in moves first: if that fails, the account is still whole under its old name.
    yield* (yield* Credentials).move(suite, record.account, input.to);
    yield* saveAccount({ ...record, account: input.to });
    if (wasDefault) {
      yield* setDefault(suite, input.to);
    }
    yield* forgetAccount(record);
    yield* removed(name, suite, record.account);
    yield* (yield* Announce).send({
      account: input.to,
      at: yield* now,
      message:
        record.status === "connected"
          ? `${name} (${input.to}) is connected.`
          : `${name} (${input.to}) needs you to sign in again. ${record.reason ?? ""}`.trim(),
      service: suite,
      sign_in_url: signInUrl(yield* publicUrl, service.id, input.to),
      status: record.status,
      ...(record.reason === undefined ? {} : { reason: record.reason }),
    });
    return { account: input.to, service: suite };
  })
);

// An event is a function its source calls: the handler returns what it was called with, and
// that is what observers see.
export const accountChangedLive = implement(accountChanged, (event) =>
  Effect.gen(function* accountChangedHandler() {
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        account: event.account,
        service: event.service,
        status: event.status,
      },
    });
    return event;
  })
);

export const getAccountLive = implement(getAccount, (input) =>
  Effect.gen(function* getAccountHandler() {
    const { record } = yield* resolve(input);
    return yield* publicAccount(record);
  })
);

export const requestLive = implement(request, (input) =>
  Effect.gen(function* requestHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { method: input.method, path: input.path } });
    const carried = yield* findService(input.service);
    if (carried.auth.type === "mcp") {
      return yield* new RequestRefused({
        reason: `${carried.name} is an MCP server: call its tools through mcp-client`,
      });
    }
    const { record, service } = yield* resolve(input);
    const response = yield* sendAs(service, record, input);
    log.set({ connect: { status: response.status } });
    return {
      account: record.account,
      body: response.body,
      content_type: response.content_type,
      headers: response.headers,
      labels: record.labels ?? [],
      status: response.status,
    };
  })
);
