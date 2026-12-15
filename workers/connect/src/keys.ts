// Accounts that are API keys. The person picks a key the secret store already holds; connect
// keeps only its name, reads the key at each use, and is the only one that sends it anywhere.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountsOf,
  announceConnected,
  findService,
  now,
  onOf,
  originOf,
  personConflict,
  publicAccount,
  saveAccount,
  setDefault,
  signInBinding,
  suiteName,
  suiteOf,
  publicUrl,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { identityBinding, whoIs } from "./api.ts";
import { signsIn, linkKey, SignInFailed } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { deliverAll } from "./deliver.ts";
import { operatorClients } from "./oauth.ts";
import { atSite, siteOf, placeOf } from "./sites.ts";
import { keyName, sharedBeyondConnect } from "./token-store.ts";

const refused = (reason: string) => new SignInFailed({ kind: "key", reason });

/**
 * Whose a key is, tried before anything is written: a key that cannot be read, or that the
 * service refuses, links nothing. A service with nothing to ask takes the key on trust.
 */
const whoseKey = Effect.fnUntraced(function* whoseKey(
  service: Service,
  trial: AccountRecord,
  secret: string
) {
  const key = yield* (yield* Credentials).trial(service, trial).pipe(
    Effect.catchTag("SignInRequired", ({ reason }) =>
      Effect.fail(
        refused(
          reason.includes("is not in the secret store")
            ? `connect could not find ${secret} in the secret store. Check the name, and that connect may read it.`
            : reason
        )
      )
    ),
    Effect.catchTag("ServiceUnavailable", ({ reason }) =>
      Effect.fail(refused(`connect could not read ${secret}: ${reason}`))
    )
  );
  const answer = yield* whoIs(service, key).pipe(
    Effect.mapError(({ message }) =>
      refused(`${service.name} could not be asked whose the key is: ${message}`)
    )
  );
  if (Option.isSome(answer) && answer.value.identity === undefined) {
    const { said, status } = answer.value;
    return yield* refused(keyCheckRefusal(service.name, status, said));
  }
  return Option.isSome(answer)
    ? (answer.value.identity ?? trial.identity)
    : trial.identity;
});

/**
 * What a person reads when a service does not say whose a key is. Only a 401 says the key itself
 * is wrong; any other answer is the service's own, word for word, and the key stays saved.
 */
export const keyCheckRefusal = (
  name: string,
  status: number,
  said: string | undefined
): string => {
  if (status === 401) {
    return `${name} refused the key (HTTP 401${said === undefined ? "" : `, ${said}`}). Check it was copied whole.`;
  }
  // A 200 that is not the service's own answer: a page from somewhere else, not a verdict on the key.
  if (status === 200) {
    return `Something answered, but not as ${name} does. Check the address and that the key is a ${name} key; the key is kept.`;
  }
  return `${name} answered HTTP ${status} when connect asked whose the key is${said === undefined ? "" : `: "${said}"`}. The key is kept; this is the check, not necessarily your key.`;
};

/** The user a key sent as basic auth goes with; none for other keys. */
const userOf = (
  service: Service,
  user: string | undefined
): Effect.Effect<string | undefined, SignInFailed> => {
  const client = service.auth.type === "client_credentials";
  if (
    !client &&
    (service.auth.type !== "api_key" || service.auth.in !== "basic")
  ) {
    return Effect.succeed(undefined);
  }
  if (user === undefined) {
    return Effect.fail(
      refused(
        client
          ? `${service.name} takes a client: say its client id, with its secret by reference.`
          : `${service.name} takes the key with a user: say which, such as the account's email.`
      )
    );
  }
  return user.includes(":")
    ? Effect.fail(refused("A user cannot hold a colon."))
    : Effect.succeed(user);
};

/**
 * A key is one account's, and never an OAuth app's client secret: linked again under another
 * name or site, it could be sent where its owner never meant it to go.
 */
export const stillFree = Effect.fnUntraced(function* stillFree(
  secret: string,
  suite: string,
  account: string
) {
  const clients = yield* operatorClients.list;
  if (clients.some((client) => client.client_secret === secret)) {
    return yield* refused(
      `${secret} is an OAuth app's client secret, not a key.`
    );
  }
  const holder = (yield* accountsOf()).find(
    (record) =>
      record.secret === secret &&
      (record.service !== suite || record.account !== account)
  );
  return holder === undefined
    ? undefined
    : yield* refused(
        `${secret} is already linked as ${holder.service} "${holder.account}". Remove that account first to use the key here.`
      );
});

/**
 * A key reference link may send: one where keys are kept, not a sign-in, and given to connect
 * alone. Linking sends the key to the service, at a site the caller may name, so another worker's
 * secret, or one any worker may read, is refused here, before anything is read or sent.
 */
const givenKey = Effect.fnUntraced(function* givenKey(secret: string) {
  const kept = keyName(secret);
  if (kept === undefined) {
    return yield* refused(
      `${secret} is where connect keeps a sign-in, not a key.`
    );
  }
  if (yield* sharedBeyondConnect(kept)) {
    return yield* refused(
      `${secret} is not a key given to connect alone. Give the key on the Accounts page, or keep it in the secret store with connect as its only reader.`
    );
  }
  return kept;
});

/**
 * The plain fields a key service asks beside its key, as given, else as the account had them, else
 * each field's default: a name the service does not ask for is refused, and so is a field left
 * empty with no default. Ready to spread on the account.
 */
const fieldsOf = Effect.fnUntraced(function* fieldsOf(
  service: Service,
  given: Readonly<Record<string, string>> | undefined,
  existing: AccountRecord | undefined
) {
  const before = existing?.fields;
  const asked =
    service.auth.type === "api_key" ? (service.auth.fields ?? []) : [];
  const unknown = Object.keys(given ?? {}).find(
    (name) => !asked.some((field) => field.name === name)
  );
  if (unknown !== undefined) {
    return yield* refused(`${service.name} asks for no field ${unknown}`);
  }
  if (asked.length === 0) {
    return {};
  }
  const fields: Record<string, string> = {};
  for (const field of asked) {
    const value = (
      given?.[field.name] ??
      before?.[field.name] ??
      field.default ??
      ""
    ).trim();
    if (value === "") {
      return yield* refused(`Give the ${field.label} for ${service.name}.`);
    }
    fields[field.name] = value;
  }
  return { fields };
});

/** Link the key the secret store holds under `secret` as an account of the service's suite. */
export const link = (input: typeof linkKey.input.Type) =>
  Effect.gen(function* linkKeyHandler() {
    const log = yield* EvlogLogger;
    const given = yield* findService(input.service);
    const suite = suiteOf(given);
    const name = suiteName(given);
    if (signsIn(given) || given.auth.type === "web_session") {
      return yield* new SignInFailed({
        kind: "not_set_up",
        reason: `${given.name} is connected by signing in, not with a key. Use connect::accounts::sign-in.`,
      });
    }
    yield* givenKey(input.secret);
    const account = yield* accountFor(suite, input.account);
    log.set({ connect: { account, service: given.id } });
    const others = yield* accountsOf(suite);
    const existing = others.find((record) => record.account === account);
    yield* stillFree(input.secret, suite, account);
    const site = yield* siteOf(
      given,
      account,
      existing,
      input.site,
      placeOf(yield* publicUrl)
    );
    const service = atSite(given, site);
    const user = yield* userOf(service, input.user ?? existing?.user);
    const kept = yield* fieldsOf(service, input.fields, existing);
    const at = yield* now;
    const trial: AccountRecord = {
      account,
      connected_at: existing?.connected_at ?? at,
      identity: existing?.identity ?? { id: input.secret, name: account },
      ...identityBinding(service),
      ...(existing?.labels === undefined ? {} : { labels: existing.labels }),
      on: {
        ...(existing === undefined ? {} : onOf(existing)),
        [service.id]: originOf(service.api.base_url),
      },
      scopes: [],
      secret: input.secret,
      service: suite,
      ...signInBinding(service),
      ...(site === undefined ? {} : { site }),
      status: "connected",
      ...(user === undefined ? {} : { user }),
      ...kept,
    };
    const identity = yield* whoseKey(service, trial, input.secret);
    // The same rules as a sign-in: an account keeps its person, and a person has one account.
    const conflict = personConflict(others, account, identity.id, site);
    if (conflict?.kind === "wrong_person") {
      return yield* new SignInFailed({
        kind: "wrong_person",
        reason: `"${account}" is ${conflict.record.identity.name}, but this key is ${identity.name}'s.`,
      });
    }
    if (conflict?.kind === "already_connected") {
      return yield* new SignInFailed({
        kind: "already_connected",
        reason: `This key is already linked as "${conflict.record.account}".`,
      });
    }
    const record = { ...trial, checked_at: at, identity };
    yield* saveAccount(record);
    if (others.length === 0) {
      yield* setDefault(suite, account);
    }
    yield* announceConnected(name, record, at);
    return yield* publicAccount(record);
  });

export const linkKeyLive = implement(linkKey, (input) =>
  link(input).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);
