// The functions other workers and agents call. Each puts what it learns on its wide event: the
// service, the account by its name, the outcome. Never a token.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountsOf,
  Announce,
  defaultOf,
  deleteAccount,
  findAccount,
  forgetAccount,
  findService,
  now,
  publicAccount,
  publicAccounts,
  publicUrl,
  saveAccount,
  services,
  setDefault,
  signInUrl,
} from "./accounts.ts";
import { sendAs } from "./api.ts";
import { checkAccount as check, checkAll } from "./check.ts";
import {
  accountChanged,
  checkAccount,
  checkAccounts,
  listAccounts,
  listServices,
  NameTaken,
  registerService,
  removeAccount,
  renameAccount,
  request,
  ServiceRejected,
  setDefaultAccount,
  signIn,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { isLoopbackHttp } from "./oauth.ts";
import { CLIENT_SECRET_PREFIX } from "./token-store.ts";

/** The service and account a call means, named on the call's wide event. */
const resolve = Effect.fnUntraced(function* resolve(input: {
  readonly service: string;
  readonly account?: string;
}) {
  const service = yield* findService(input.service);
  const record = yield* findAccount(service.id, input.account);
  const log = yield* EvlogLogger;
  log.set({ connect: { account: record.account, service: service.id } });
  return { record, service };
});

/** The name a new sign-in gets when none is given: the default account's, or main. */
export const accountFor = Effect.fnUntraced(function* accountFor(
  service: string,
  account: string | undefined
) {
  return account ?? Option.getOrElse(yield* defaultOf(service), () => "main");
});

// Tokens and sign-ins travel to these addresses, so each is HTTPS, or this machine itself.
const safeAddress = (address: string): boolean =>
  URL.canParse(address) &&
  (new URL(address).protocol === "https:" || isLoopbackHttp(address));

// What connect itself puts on the consent address, or what would move the answer away from
// its callback.
const RESERVED = new Set([
  "client_id",
  "code_challenge",
  "code_challenge_method",
  "redirect_uri",
  "request",
  "request_uri",
  "response_mode",
  "response_type",
  "scope",
  "state",
]);

/** Why a service's description cannot be taken, if it cannot. */
export const whyNot = (service: Service): string | undefined => {
  const { api, auth, identity } = service;
  const addresses = [
    api.base_url,
    auth.issuer,
    auth.authorization_endpoint,
    auth.token_endpoint,
    auth.registration_endpoint,
  ].filter((address) => address !== undefined);
  const unsafe = addresses.find((address) => !safeAddress(address));
  if (unsafe !== undefined) {
    return `${unsafe} is not an HTTPS address`;
  }
  const reserved = Object.keys(auth.authorization_params ?? {}).find((name) =>
    RESERVED.has(name)
  );
  if (reserved !== undefined) {
    return `authorization_params may not set ${reserved}; connect sets it`;
  }
  if (!identity.path.startsWith("/")) {
    return `identity.path must be a path under ${api.base_url}`;
  }
  if (
    auth.client.type === "configured" &&
    auth.client.client_secret !== undefined &&
    !auth.client.client_secret.startsWith(CLIENT_SECRET_PREFIX)
  ) {
    return `client_secret names where the secret is stored and must start with ${CLIENT_SECRET_PREFIX}`;
  }
  return undefined;
};

export const registerServiceLive = implement(registerService, (service) =>
  Effect.gen(function* registerServiceHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { service: service.id } });
    const reason = whyNot(service);
    if (reason !== undefined) {
      return yield* new ServiceRejected({ reason });
    }
    yield* services.set(service.id, service);
    return {
      service: service.id,
      sign_in_url: signInUrl(yield* publicUrl, service.id),
    };
  })
);

export const listServicesLive = implement(listServices, () =>
  Effect.gen(function* listServicesHandler() {
    const base = yield* publicUrl;
    const records = yield* accountsOf();
    const known = yield* services.list;
    return {
      services: known
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .map((service) => ({
          accounts: records
            .filter((record) => record.service === service.id)
            .map((record) => record.account),
          id: service.id,
          name: service.name,
          sign_in_url: signInUrl(base, service.id),
        })),
    };
  })
);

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
    const account = yield* accountFor(service.id, input.account);
    log.set({ connect: { account, service: service.id } });
    return {
      account,
      service: service.id,
      url: signInUrl(yield* publicUrl, service.id, account),
    };
  })
);

export const checkAccountLive = implement(checkAccount, (input) =>
  Effect.gen(function* checkAccountHandler() {
    const log = yield* EvlogLogger;
    const { record, service } = yield* resolve(input);
    log.set({ connect: { result: yield* check(service, record) } });
    return yield* publicAccount(yield* findAccount(service.id, record.account));
  })
);

export const checkAccountsLive = implement(checkAccounts, (input) =>
  Effect.gen(function* checkAccountsHandler() {
    const log = yield* EvlogLogger;
    const result = yield* checkAll(input.force === true);
    log.set({ connect: result });
    return result;
  })
);

export const setDefaultAccountLive = implement(setDefaultAccount, (input) =>
  Effect.gen(function* setDefaultHandler() {
    const { record, service } = yield* resolve(input);
    yield* setDefault(service.id, record.account);
    return { account: record.account, service: service.id };
  })
);

const removed = Effect.fnUntraced(function* removed(
  service: Service,
  account: string
) {
  yield* (yield* Announce).send({
    account,
    at: yield* now,
    message: `${service.name} (${account}) was removed.`,
    service: service.id,
    status: "removed",
  });
});

export const removeAccountLive = implement(removeAccount, (input) =>
  Effect.gen(function* removeAccountHandler() {
    const { record, service } = yield* resolve(input);
    // The record goes first: an account without a saved sign-in asks for a new one, while a
    // saved sign-in without an account would be a token nothing lists.
    yield* deleteAccount(record);
    yield* (yield* Credentials)
      .forget(service.id, record.account)
      .pipe(
        Effect.catchTag("ServiceUnavailable", ({ reason }) =>
          Effect.logWarning(`its saved sign-in was not deleted: ${reason}`)
        )
      );
    yield* removed(service, record.account);
    return { account: record.account, service: service.id };
  })
);

export const renameAccountLive = implement(renameAccount, (input) =>
  Effect.gen(function* renameAccountHandler() {
    const log = yield* EvlogLogger;
    const { record, service } = yield* resolve(input);
    log.set({ connect: { to: input.to } });
    if (input.to === record.account) {
      return { account: record.account, service: service.id };
    }
    const taken = yield* findAccount(service.id, input.to).pipe(Effect.option);
    if (Option.isSome(taken)) {
      return yield* new NameTaken({ account: input.to, service: service.id });
    }
    const wasDefault = Option.contains(
      yield* defaultOf(service.id),
      record.account
    );
    // The sign-in moves first: if that fails, the account is still whole under its old name.
    yield* (yield* Credentials).move(service.id, record.account, input.to);
    yield* saveAccount({ ...record, account: input.to });
    if (wasDefault) {
      yield* setDefault(service.id, input.to);
    }
    yield* forgetAccount(record);
    yield* removed(service, record.account);
    yield* (yield* Announce).send({
      account: input.to,
      at: yield* now,
      message:
        record.status === "connected"
          ? `${service.name} (${input.to}) is connected.`
          : `${service.name} (${input.to}) needs you to sign in again. ${record.reason ?? ""}`.trim(),
      service: service.id,
      sign_in_url: signInUrl(yield* publicUrl, service.id, input.to),
      status: record.status,
      ...(record.reason === undefined ? {} : { reason: record.reason }),
    });
    return { account: input.to, service: service.id };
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

export const requestLive = implement(request, (input) =>
  Effect.gen(function* requestHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { method: input.method, path: input.path } });
    const { record, service } = yield* resolve(input);
    const response = yield* sendAs(service, record, input);
    log.set({ connect: { status: response.status } });
    return {
      account: record.account,
      body: response.body,
      status: response.status,
    };
  })
);
