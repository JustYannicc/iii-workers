// Accounts that are API keys. The person picks a key the secret store already holds; connect
// keeps only its name, reads the key at each use, and is the only one that sends it anywhere.
import { createHash } from "node:crypto";

import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountsOf,
  announceConnected,
  createAccount,
  findService,
  membersOf,
  modifyAccount,
  now,
  onOf,
  originOf,
  personConflict,
  publicAccount,
  services,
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
import { bindKey, releaseKey, reserveKey } from "./key-bindings-store.ts";
import {
  destinationsOf,
  keyMayGo,
  savedKeyName,
  takenTogether,
} from "./key-bindings.ts";
import { operatorClients } from "./oauth.ts";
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
  // A transport failure's message can hold the address, and a key sent in the query with it.
  const answer = yield* whoIs(service, key).pipe(
    Effect.mapError(() =>
      refused(
        `${service.name} could not be reached to ask whose the key is. Try again in a moment.`
      )
    )
  );
  if (Option.isSome(answer) && answer.value.identity === undefined) {
    const { status, withheld } = answer.value;
    return yield* refused(
      withheld === true
        ? `${service.name} said who the key is for in a form connect will not keep: it could hold the key. Try once more; if it says so again, the description of ${service.name} reads the wrong field for who signed in, and whoever runs this engine should correct it.`
        : keyCheckRefusal(service.name, status)
    );
  }
  return Option.isSome(answer)
    ? (answer.value.identity ?? trial.identity)
    : trial.identity;
});

/** What a key check's answer means, by its status: connect never repeats the service's own words. */
const ANSWERED = new Map<number, string>([
  [200, "answered, but not with whose the key is"],
  [402, "wants a payment for this key first (HTTP 402)"],
  [403, "does not let this key ask whose it is (HTTP 403)"],
  [404, "has nothing where connect asks whose the key is (HTTP 404)"],
  [429, "is too busy to answer now (HTTP 429). Try again in a minute"],
]);

/**
 * What a person reads when a service does not say whose a key is, from the answer's status alone:
 * only a 401 says the key itself is wrong, and nothing the service wrote is passed on, since a
 * message may echo the key in a form no filter knows.
 */
export const keyCheckRefusal = (name: string, status: number): string => {
  if (status === 401) {
    return `${name} refused the key (HTTP 401). Check it was copied whole.`;
  }
  const meant =
    ANSWERED.get(status) ??
    (status >= 500
      ? `had trouble answering (HTTP ${status}). Try again later`
      : `answered HTTP ${status} when connect asked whose the key is`);
  return `${name} ${meant}. This is the check, not necessarily your key.`;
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
/** How a link names the account: as asked (the default), or for whom the service says the key is. */
interface LinkOptions {
  readonly nameByIdentity?: boolean;
  /** The name of a key this very call put in the store: it is bound where it connects. */
  readonly fresh?: string;
}

/**
 * The id of an account whose key nobody can name: one per key, from a hash of where it is kept,
 * so the account says nothing of the reference and two such keys are two people.
 */
const unnamedId = (secret: string) =>
  `key:${createHash("sha256").update(secret).digest("hex").slice(0, 16)}`;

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
  const together: Service[] = [];
  for (const member of yield* membersOf(suiteOf(service))) {
    if (member.id !== service.id && (yield* takenTogether(member, service))) {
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
    identity.id === unnamedId(secret) ? service.name : identity.name,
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

/** What placing a linked account needs to know besides the record. */
interface Placing {
  readonly byIdentity: boolean;
  readonly existing: AccountRecord | undefined;
  readonly given: Service;
  readonly secret: string;
  readonly site: string | undefined;
  readonly suite: string;
}

/** Tries to place a link before another link written at the same moment wins every time. */
const PLACE_ATTEMPTS = 5;

const meanwhile = (named: string) =>
  new SignInFailed({
    kind: "busy",
    reason: `"${named}" was connected or changed while this key was checked. Look at it, then try again.`,
  });

/**
 * Stores a linked account without overwriting one written meanwhile: a new name is created only
 * if nobody holds it, an account linked again is replaced only while it is still the one the link
 * read, and a name taken meanwhile is named again from a fresh read, with the same rules as a
 * sign-in (an account keeps its person, a person has one account) checked on that read.
 */
const placeAccount = Effect.fnUntraced(function* placeAccount(
  trial: AccountRecord,
  { byIdentity, existing, given, secret, site, suite }: Placing
) {
  for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt += 1) {
    const current = yield* accountsOf(suite);
    const named = byIdentity
      ? namedFor(trial.identity, secret, given, current)
      : trial.account;
    yield* refuseConflict(
      personConflict(current, named, trial.identity.id, site),
      named,
      trial.identity.name
    );
    const record = { ...trial, account: named };
    const stored = current.find((one) => one.account === named);
    const relinked = existing?.account === named;
    // Another account under this name, or the account linked again removed meanwhile.
    if ((stored !== undefined) !== relinked) {
      return yield* meanwhile(named);
    }
    const written =
      stored === undefined
        ? yield* createAccount(record)
        : Option.isSome(
            yield* modifyAccount(stored, (latest) =>
              JSON.stringify(latest) === JSON.stringify(existing)
                ? Option.some(record)
                : Option.none()
            )
          );
    if (written) {
      return { first: current.length === 0, record };
    }
    if (stored !== undefined) {
      return yield* meanwhile(named);
    }
  }
  return yield* meanwhile(trial.account);
});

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
    const keptAs = yield* givenKey(input.secret);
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
    // A key goes only where it was kept for; one this call itself kept is bound when it connects.
    const approved =
      options.fresh === keptAs
        ? undefined
        : yield* keyMayGo(keptAs, input.secret, {
            at: service,
            given,
            known: yield* services.list,
            site,
          });
    // The suite's services the key turns on with it, only at origins it was approved for.
    const together = (yield* turnedOnTogether(given)).filter(
      (member) =>
        approved === undefined ||
        destinationsOf(member).every((origin) => approved.includes(origin))
    );
    const user = yield* userOf(service, input.user ?? existing?.user);
    const kept = yield* fieldsOf(service, input.fields, existing);
    const at = yield* now;
    const trial: AccountRecord = {
      account,
      connected_at: existing?.connected_at ?? at,
      identity: existing?.identity ?? {
        id: unnamedId(input.secret),
        name: account,
      },
      ...identityBinding(service),
      ...(existing?.labels === undefined ? {} : { labels: existing.labels }),
      on: {
        ...(existing === undefined ? {} : onOf(existing)),
        ...Object.fromEntries(
          together.map((member) => [member.id, originOf(member.api.base_url)])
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
    const placed = yield* placeAccount(
      { ...trial, checked_at: at, identity },
      { byIdentity, existing, given, secret: input.secret, site, suite }
    );
    // From now on the key goes only to these services, at this site and these origins.
    yield* bindKey(
      keptAs,
      given.id,
      site,
      [service, ...together].flatMap(destinationsOf)
    );
    if (placed.first) {
      yield* setDefault(suite, placed.record.account);
    }
    yield* announceConnected(name, placed.record, at);
    return yield* publicAccount(placed.record);
  });

export const linkKeyLive = implement(linkKey, (input) =>
  link(input).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);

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
    // The name is reserved first: no other call uses it until this one binds or releases it.
    if (!(yield* reserveKey(name, service.id))) {
      return yield* new SignInFailed({
        kind: "store",
        reason: "The key could not be kept. Try again in a moment.",
      });
    }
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
    // One an account holds by now stays, whatever failed after the account was saved.
    const secret = `secret://${name}`;
    return yield* link(
      { ...extras, secret, service: service.id },
      { fresh: name, nameByIdentity: true }
    ).pipe(
      Effect.tapError(() =>
        Effect.gen(function* takeBack() {
          // Only while still reserved, which nobody else can use: never a key an account holds.
          const released = yield* releaseKey(name);
          const held = (yield* accountsOf()).some(
            (record) => record.secret === secret
          );
          if (released && !held) {
            yield* store.remove(name);
          }
        }).pipe(Effect.ignore)
      )
    );
  }).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);
