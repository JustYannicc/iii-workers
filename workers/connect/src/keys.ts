// Accounts that are API keys. The person picks a key the secret store already holds; connect
// keeps only its name, reads the key at each use, and is the only one that sends it anywhere.
import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountsOf,
  announceConnected,
  findService,
  membersOf,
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
import { linkKey, linkNewKey, SignInFailed, signsIn } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { deliverAll } from "./deliver.ts";
import { operatorClients } from "./oauth.ts";
import { ownerOf } from "./service-owners.ts";
import { atSite, siteOf, placeOf } from "./sites.ts";
import { keyName, sharedBeyondConnect, TokenStore } from "./token-store.ts";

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
): string =>
  status === 401
    ? `${name} refused the key (HTTP 401${said === undefined ? "" : `, ${said}`}). Check it was copied whole.`
    : `${name} answered HTTP ${status} when connect asked whose the key is${said === undefined ? "" : `: "${said}"`}. The key is kept; this is the check, not necessarily your key.`;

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
/** How a link names the account: as asked (the default), or for whom the service says the key is. */
interface LinkOptions {
  readonly nameByIdentity?: boolean;
}

/** A label for an account, from whom the service says it is: an email or a login, as a label is spelled. */
export const labelFrom = (who: string, taken: readonly string[]): string => {
  const base =
    who
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "")
      .slice(0, 28)
      .replaceAll(/-+$/gu, "") || "main";
  let label = base;
  for (let more = 2; taken.includes(label); more += 1) {
    label = `${base}-${more}`;
  }
  return label;
};

/** The suite's key services one key turns on: the same worker's, taking the key the same way. */
const turnedOnTogether = Effect.fnUntraced(function* turnedOnTogether(
  service: Service
) {
  const owner = yield* ownerOf(service.id);
  const together: Service[] = [];
  for (const member of yield* membersOf(suiteOf(service))) {
    if (
      member.id !== service.id &&
      Option.isSome(owner) &&
      Option.contains(yield* ownerOf(member.id), owner.value) &&
      JSON.stringify(member.auth) === JSON.stringify(service.auth) &&
      member.site === undefined &&
      service.site === undefined
    ) {
      together.push(member);
    }
  }
  return together;
});

/**
 * The name a link starts with: the one asked for, the suite's default, or, when the account is to
 * be named for whom the key is, a provisional one no account has until the service says.
 */
const askedName = (
  suite: string,
  account: string | undefined,
  byIdentity: boolean,
  others: readonly AccountRecord[]
) =>
  byIdentity
    ? Effect.succeed(
        labelFrom(
          `new-${crypto.randomUUID().slice(0, 8)}`,
          others.map((record) => record.account)
        )
      )
    : accountFor(suite, account);

/** An account named for whom the key is; a key nobody can name keeps the service's own name. */
const namedFor = (
  identity: { readonly id: string; readonly name: string },
  secret: string,
  service: Service,
  others: readonly AccountRecord[]
) =>
  labelFrom(
    identity.id === secret ? service.name : identity.name,
    others.map((record) => record.account)
  );

/** The same rules as a sign-in: an account keeps its person, and a person has one account. */
const refuseConflict = (
  conflict: ReturnType<typeof personConflict>,
  named: string,
  who: string
) => {
  if (conflict?.kind === "wrong_person") {
    return Effect.fail(
      new SignInFailed({
        kind: "wrong_person",
        reason: `"${named}" is ${conflict.record.identity.name}, but this key is ${who}'s.`,
      })
    );
  }
  return conflict?.kind === "already_connected"
    ? Effect.fail(
        new SignInFailed({
          kind: "already_connected",
          reason: `This key is already linked as "${conflict.record.account}".`,
        })
      )
    : Effect.void;
};

export const link = (
  input: typeof linkKey.input.Type,
  options: LinkOptions = {}
) =>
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
    const others = yield* accountsOf(suite);
    const byIdentity =
      options.nameByIdentity === true && input.account === undefined;
    const asked = yield* askedName(suite, input.account, byIdentity, others);
    log.set({ connect: { account: asked, service: given.id } });
    const existing = others.find((record) => record.account === asked);
    const account = asked;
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
        ...Object.fromEntries(
          (yield* turnedOnTogether(given)).map((member) => [
            member.id,
            originOf(member.api.base_url),
          ])
        ),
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
    const named = byIdentity
      ? namedFor(identity, input.secret, given, others)
      : account;
    // The same rules as a sign-in: an account keeps its person, and a person has one account.
    const conflict = personConflict(others, named, identity.id, site);
    yield* refuseConflict(conflict, named, identity.name);
    const record = { ...trial, account: named, checked_at: at, identity };
    yield* saveAccount(record);
    if (others.length === 0) {
      yield* setDefault(suite, named);
    }
    yield* announceConnected(name, record, at);
    return yield* publicAccount(record);
  });

export const linkKeyLive = implement(linkKey, (input) =>
  link(input).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);

/** The name the page's key field saved a service's key under before connect took keys itself. */
export const savedKeyName = (service: string) =>
  `${service.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_")}_MAIN_KEY`;

/** A key kept for the page: named for the suite and nothing the person is shown. */
const keptKeyName = (suite: string) =>
  `${suite.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_")}_KEY_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

/** What a link takes besides the key: the site, the plain fields and the user, when given. */
interface LinkExtras {
  fields?: Readonly<Record<string, string>>;
  site?: string;
  user?: string;
}

const extrasOf = (input: typeof linkNewKey.input.Type): LinkExtras => {
  const extras: LinkExtras = {};
  if (input.fields !== undefined) {
    extras.fields = input.fields;
  }
  if (input.site !== undefined) {
    extras.site = input.site;
  }
  if (input.user !== undefined) {
    extras.user = input.user;
  }
  return extras;
};

export const linkNewKeyLive = implement(linkNewKey, (input) =>
  Effect.gen(function* linkNewKeyHandler() {
    const service = yield* findService(input.service);
    const store = yield* TokenStore;
    const extras = extrasOf(input);
    // A key saved on the page before, and never connected: connected now as it is.
    if (input.key === undefined) {
      return yield* link(
        {
          ...extras,
          secret: `secret://${savedKeyName(service.id)}`,
          service: service.id,
        },
        { nameByIdentity: true }
      );
    }
    const name = keptKeyName(suiteOf(service));
    const written = yield* store
      .write(name, Redacted.make(input.key), Option.none())
      .pipe(
        Effect.mapError(
          () =>
            new SignInFailed({
              kind: "store",
              reason:
                "The key could not be kept in the secret store. Try again in a moment.",
            })
        )
      );
    if (!written) {
      return yield* new SignInFailed({
        kind: "store",
        reason:
          "The key could not be kept in the secret store. Try again in a moment.",
      });
    }
    // A key that does not connect is taken out of the store again; the page still holds it.
    return yield* link(
      { ...extras, secret: `secret://${name}`, service: service.id },
      { nameByIdentity: true }
    ).pipe(Effect.tapError(() => store.remove(name).pipe(Effect.ignore)));
  }).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);
