// Accounts that are API keys. The person picks a key the secret store already holds; connect
// keeps only its name, reads the key at each use, and is the only one that sends it anywhere.
import { Cause, Effect, Option, Predicate, Redacted, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  accountAt,
  accountFor,
  accountsOf,
  announceConnected,
  createAccount,
  membersOf,
  keepingGiven,
  modifyAccount,
  movedSince,
  namedBy,
  namesTaken,
  now,
  onOf,
  boundOf,
  pageMarkOf,
  personConflict,
  publicAccount,
  services,
  setDefault,
  signInBinding,
  suiteName,
  suiteOf,
  unnamedId,
  unnamedIdentity,
  vaultItemOf,
  withNewAccountId,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { identityBinding, identityOrigin, tryProof, whoIs } from "./api.ts";
import type { CallingWorker } from "./calling-worker.ts";
import { paidMiss } from "./check-retry.ts";
import { canConnect } from "./connection-status.ts";
import { linkKey, linkNewKey, signsIn } from "./contracts.ts";
import type { Service, SignInFailed, UnknownService } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import {
  copyPasted,
  giveOnce,
  keptAccess,
  moveSiblings,
  reconcileReviews,
} from "./declared-copies.ts";
import { acceptedFor, perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { consented, fitsValue, mayPaste } from "./declared-gate.ts";
import { holdsTakenOver } from "./declared-permission.ts";
import { besideTakeOver } from "./declared-takeover-alone.ts";
import { deliverAll } from "./deliver.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { withoutTheirs } from "./inputs-ahead.ts";
import { letGoOfTheirs } from "./inputs.ts";
import { endKey, markLeaving } from "./kept-keys.ts";
import {
  bindKey,
  bindings,
  isReserved,
  releaseKey,
  reserveKey,
} from "./key-bindings-store.ts";
import {
  destinationsOf,
  keyMayGo,
  savedKeyName,
  takenTogether,
} from "./key-bindings.ts";
import { asksKeyEnd, noteKeyEnd } from "./key-end.ts";
import { clientSecrets } from "./oauth-clients.ts";
import { mayUseKeyOf } from "./owner-only.ts";
import { ownPlace } from "./place.ts";
import { bestToProve, costsToProve, mayBeAsked } from "./proof.ts";
import { nameOf, say, sayingOf, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { keptKeyName } from "./secret-names.ts";
import { stillLeftOut } from "./service-choice.ts";
import { atSite, siteOf } from "./sites.ts";
import { findForStart } from "./start-service.ts";
import { keyName, sharedBeyondConnect, TokenStore } from "./token-store.ts";
import { changingLinks } from "./web-links.ts";

const refused = (reason: Said): SignInFailed => signInFailed("key", reason);

/** Whose a key is, and what a real call to the service with it showed. */
type Tried = Pick<
  AccountRecord,
  | "check_retry"
  | "identity"
  | "key_worked_at"
  | "paid_checks"
  | "proved_at"
  | "used_at"
>;

/**
 * Whose a key is, tried before anything is written: a key that cannot be read, or that the
 * service refuses, links nothing. A service that cannot say whose a key is is asked the small read
 * its description names (api.check), at the best of the services that take the key; one that did not
 * answer that is saved, and checked again soon. One with nothing to ask is saved unproved.
 */
const whoseKey = Effect.fnUntraced(function* whoseKey(
  service: Service,
  trial: AccountRecord,
  takers: readonly Service[]
) {
  // Both failures are connect's own (credentials.ts), said again from the phrase they carry; the
  // key's reference is never said, since a failure names no secret's name.
  // Asked of the service now: a token held from before would pass another client's id, or a client
  // revoked since.
  const key = yield* (yield* Credentials).trial(service, trial, true).pipe(
    Effect.catchTag("SignInRequired", (failure) => {
      const said = fromSaid(failure);
      return Effect.fail(
        refused(
          sayingOf(said).id === "credentials.key-missing"
            ? say("keys.not-found")
            : said
        )
      );
    }),
    Effect.catchTag("ServiceUnavailable", (failure) =>
      Effect.fail(refused(say("keys.unreadable", { why: fromSaid(failure) })))
    )
  );
  const serviceName = nameOf(service);
  // A transport failure's message can hold the address, and a key sent in the query with it.
  const answer = yield* whoIs(service, key).pipe(
    Effect.mapError(() =>
      refused(say("keys.unreachable", { service: serviceName }))
    )
  );
  if (Option.isSome(answer) && answer.value.identity === undefined) {
    const { refusedInBody, status, withheld } = answer.value;
    if (refusedInBody === true) {
      return yield* refused(say("keys.refused", { service: serviceName }));
    }
    return yield* refused(
      withheld === true
        ? say("keys.withheld", { service: serviceName })
        : (whereAndWho(service, status) ?? keyCheckRefusal(service, status))
    );
  }
  const at = yield* now;
  if (Option.isSome(answer)) {
    return {
      identity: answer.value.identity ?? trial.identity,
      proved_at: at,
      used_at: { [service.id]: at },
    } satisfies Tried;
  }
  const { identity } = trial;
  const [asked = service] = bestToProve([service, ...takers]);
  const shown = yield* tryProof(atSite(asked, trial.site), key);
  if (shown === "refused") {
    return yield* refused(say("keys.refused", { service: serviceName }));
  }
  // A client's own token was just made by the service: that is its answer.
  const proved =
    shown === "proved" || service.auth.type === "client_credentials";
  if (!proved && costsToProve(asked)) {
    // That was the one check: it is made again only because it was not answered.
    return { identity, ...paidMiss(0, Date.parse(at)) } satisfies Tried;
  }
  return (
    proved
      ? {
          identity,
          key_worked_at: at,
          proved_at: at,
          used_at: { [asked.id]: at },
        }
      : { identity }
  ) satisfies Tried;
});

/** What a key check's answer means, by its status: connect never repeats the service's own words. */
const ANSWERED = new Map<number, Said>([
  [200, say("keys.answered-200")],
  [402, say("keys.answered-402")],
  [403, say("keys.answered-403")],
  [404, say("keys.answered-404")],
  [429, say("keys.answered-429")],
]);

/**
 * What a person reads when a service does not say whose a key is, from the answer's status alone:
 * only a 401 says the key itself is wrong, and nothing the service wrote is passed on, since a
 * message may echo the key in a form no filter knows.
 */
export const keyCheckRefusal = (
  of: { readonly id: string; readonly name: string },
  status: number
): Said => {
  const service = nameOf(of);
  if (status === 401) {
    return say("keys.refused-401", { service });
  }
  const meant =
    ANSWERED.get(status) ??
    (status >= 500
      ? say("keys.answered-server", { status })
      : say("keys.answered-other", { status }));
  return say("keys.check-answered", { meant, service });
};

/**
 * What a refusal says of what the person gave beside the key, where it can: the address, for a
 * service each account has at its own, and the user, for a key sent as basic auth.
 */
const whereAndWho = (
  { auth, id, site }: Service,
  status: number
): Said | undefined => {
  const service = nameOf({ id });
  if (site !== undefined && status === 404) {
    return say("keys.nothing-at-site", { service });
  }
  if (auth.type !== "api_key" || auth.in !== "basic") {
    return undefined;
  }
  if (status === 401) {
    return say("keys.refused-with-user", { service });
  }
  return status === 403 ? say("keys.user-not-let-in", { service }) : undefined;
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
          ? say("keys.takes-client", { service: nameOf(service) })
          : say("keys.takes-user", { service: nameOf(service) })
      )
    );
  }
  return user.includes(":")
    ? Effect.fail(refused(say("keys.user-colon")))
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
  // The reference is not said: a failure names no secret's name.
  if ((yield* clientSecrets).includes(secret)) {
    return yield* refused(say("keys.client-secret"));
  }
  const holder = (yield* accountsOf()).find(
    (record) =>
      record.secret === secret &&
      (record.service !== suite || record.account !== account)
  );
  return holder === undefined
    ? undefined
    : yield* refused(say("keys.linked-elsewhere"));
});

/**
 * A key reference link may send: one where keys are kept, not a sign-in, and given to connect
 * alone. Linking sends the key to the service, at a site the caller may name, so another worker's
 * secret, or one any worker may read, is refused here, before anything is read or sent.
 */
const givenKey = Effect.fnUntraced(function* givenKey(secret: string) {
  // The reference is not said: a failure names no secret's name.
  const kept = keyName(secret);
  if (kept === undefined) {
    return yield* refused(say("keys.is-sign-in"));
  }
  if (yield* sharedBeyondConnect(kept)) {
    return yield* refused(say("keys.shared"));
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
    // The field named is the caller's until it matches one the description asks for.
    return yield* refused(
      say("keys.no-such-field", { service: nameOf(service) })
    );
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
      return yield* refused(
        say("keys.field-empty", { service: nameOf(service) })
      );
    }
    fields[field.name] = value;
  }
  return { fields };
});

/** Link the key the secret store holds under `secret` as an account of the service's suite. */
/** How a link names the account: as asked (the default), or for whom the service says the key is. */
interface LinkOptions {
  readonly nameByIdentity?: boolean;
  /**
   * Whether the key was given on connect's page in the console (a page-only function), so the
   * account carries the page's mark: never for connect's own HTML page, which any request reaches.
   */
  readonly onPage?: boolean;
  /** Judges the service as it is described now, before the key is sent: another read may differ. */
  readonly allowed?: (
    service: Service
  ) => Effect.Effect<void, SignInFailed, CallingWorker | IIIWorker>;
  /** The key was kept on this server before, and its declaration lets connect take it over. */
  readonly takenOver?: boolean;
  /** The name of a key this very call put in the store: it is bound where it connects. */
  readonly fresh?: string;
  /** The item of the person's vault connect took the key from, by its name (vault-keys.ts). */
  readonly fromVault?: string;
  /** Run right before the account is written: from here on a broken call may have written it. */
  readonly placing?: Effect.Effect<void>;
  /** A key that replaces the named account's: refused if that account is gone by now. */
  readonly replacing?: boolean;
  /**
   * The key is for the account, whichever of its services it names: it is checked at that one, and
   * leaves it off where the person left it out (askedWithout).
   */
  readonly keepsOut?: boolean;
  /**
   * Whether the person chose the name (`named` on a new account): by default, when the caller
   * gave one. Connect's own form passes whether the person changed the name it suggested.
   */
  readonly named?: boolean;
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

/** Whether the person left the service out of the account. */
const isLeftOut = (record: AccountRecord | undefined, service: string) =>
  record?.left_out?.includes(service) === true;

const judged = (service: Service, { allowed }: LinkOptions) =>
  allowed === undefined ? Effect.void : allowed(service);

/**
 * The suite's key services one key turns on: the same worker's, taking the key the same way, and
 * each allowed the key by itself where the link judges that.
 */
const turnedOnTogether = Effect.fnUntraced(function* turnedOnTogether(
  service: Service,
  options: LinkOptions
) {
  const together: Service[] = [];
  for (const member of yield* membersOf(suiteOf(service))) {
    if (
      member.id !== service.id &&
      canConnect(member) &&
      (yield* takenTogether(member, service)) &&
      (yield* Effect.isSuccess(judged(member, options)))
    ) {
      together.push(member);
    }
  }
  return together;
});

/**
 * Whether a service that says who is signed in names the account's person as the one its key was
 * checked at does, or cannot say it at all: a check that finds another name takes the key for
 * somebody else's.
 */
const namesAlike = (
  { identity }: Service,
  checkedAt: Service,
  record: AccountRecord
) =>
  identity === undefined ||
  (checkedAt.identity === undefined
    ? !unnamedIdentity(record)
    : identity.id === checkedAt.identity.id);

/**
 * A service an account's next check asks when a key for it leaves the service it names off, or none
 * when that one is turned on. It stays off where the person left it out, others that take the same
 * key (`together`) are on, and that check goes through whichever service it asks: each is one the
 * key was given for, or has not moved since the account turned it on, and all say at one address
 * who is signed in, by the name the account has. One that is on and not registered at the moment
 * cannot be judged.
 */
const askedWithout = Effect.fnUntraced(function* askedWithout(
  record: AccountRecord | undefined,
  service: Service,
  together: readonly Service[]
) {
  if (
    record === undefined ||
    !isLeftOut(record, service.id) ||
    together.length === 0
  ) {
    return;
  }
  const given = new Set(together.map(({ id }) => id));
  const members = yield* membersOf(suiteOf(service));
  const known = new Set(members.map(({ id }) => id));
  if (!Object.keys(onOf(record)).every((id) => known.has(id))) {
    return;
  }
  const asked = mayBeAsked(
    members.filter(
      ({ id }) =>
        id !== service.id && (given.has(id) || Object.hasOwn(onOf(record), id))
    )
  );
  const [first] = asked;
  const goesThrough = asked.every(
    (each) =>
      (given.has(each.id) || movedSince(each, record).length === 0) &&
      identityOrigin(each) === identityOrigin(first ?? each) &&
      namesAlike(each, service, record)
  );
  return goesThrough ? first : undefined;
});

/**
 * An account as its checked key leaves it: with the service the key was checked at on, unless the
 * key is for the account and leaves that one off. Then the account is bound to the identity address
 * of the services its next check may ask.
 */
const keyed = Effect.fnUntraced(function* keyed(
  existing: AccountRecord | undefined,
  trial: AccountRecord,
  given: Service,
  together: readonly Service[],
  { keepsOut }: LinkOptions
) {
  const all = onOf(trial);
  const asked =
    keepsOut === true
      ? yield* askedWithout(existing, given, together)
      : undefined;
  if (asked === undefined) {
    return { ...trial, ...stillLeftOut(existing, Object.keys(all)) };
  }
  const on = Struct.omit(all, [given.id]);
  return {
    ...Struct.omit(trial, ["identity_origin"]),
    ...identityBinding(asked),
    on,
    ...stillLeftOut(existing, Object.keys(on)),
  };
});

/** The mark of a key connect took over from where it was kept before (declared-takeover.ts). */
const takenOverOf = (
  { takenOver }: LinkOptions,
  secret: string
): Pick<AccountRecord, "taken_over"> =>
  takenOver === true ? { taken_over: secret } : {};

/**
 * The name a link starts with: the one asked for, the suite's default, or, when the account is to
 * be named for whom the key is, a provisional one no account has until the service says.
 */
const askedName = (
  suite: string,
  account: string | undefined,
  byIdentity: boolean
) =>
  byIdentity
    ? namesTaken(suite).pipe(
        Effect.map((taken) =>
          labelFrom(`new-${crypto.randomUUID().slice(0, 8)}`, taken)
        )
      )
    : accountFor(suite, account);

/**
 * An account named for whom the key is. A key nobody can name is named for what it connects: the
 * suite when it turns on more than one of its services (never one member, such as a suite's
 * geocoding service), else the service.
 */
const namedFor = (
  identity: { readonly id: string; readonly name: string },
  secret: string,
  service: Service,
  turnsOn: number,
  taken: readonly string[]
) => {
  if (identity.id !== unnamedId(secret) && identity.id !== secret) {
    return labelFrom(identity.name, taken);
  }
  return labelFrom(
    turnsOn > 1 ? (service.suite?.name ?? service.name) : service.name,
    taken
  );
};

/** The same rules as a sign-in: an account keeps its person, and a person has one account. */
const refuseConflict = (
  conflict: ReturnType<typeof personConflict>,
  given: Service
) => {
  // No label and no identity is said: a label may have been made from an identity.
  if (conflict?.kind === "wrong_person") {
    return Effect.fail(signInFailed("wrong_person", say("keys.wrong-person")));
  }
  return conflict?.kind === "already_connected"
    ? Effect.fail(
        signInFailed(
          "already_connected",
          say("keys.already-linked", { suite: suiteNameOf(given) })
        )
      )
    : Effect.void;
};

/** What placing a linked account needs to know besides the record. */
interface Placing {
  readonly byIdentity: boolean;
  readonly existing: AccountRecord | undefined;
  readonly given: Service;
  readonly placing: LinkOptions["placing"];
  readonly secret: string;
  readonly site: string | undefined;
  readonly suite: string;
}

/** Tries to place a link before another link written at the same moment wins every time. */
const PLACE_ATTEMPTS = 5;

const meanwhile = () => signInFailed("busy", say("keys.meanwhile"));

/** A key that replaces an account's: refused when that account is gone by now. */
const stillThere = (replacing: boolean, existing: AccountRecord | undefined) =>
  replacing && existing === undefined ? Effect.fail(meanwhile()) : Effect.void;

/**
 * Stores a linked account without overwriting one written meanwhile: a new name is created only
 * if nobody holds it, an account linked again is replaced only while it is still the one the link
 * read, and a name taken meanwhile is named again from a fresh read, with the same rules as a
 * sign-in (an account keeps its person, a person has one account) checked on that read.
 */
const placeAccount = Effect.fnUntraced(function* placeAccount(
  trial: AccountRecord,
  { byIdentity, existing, given, placing, secret, site, suite }: Placing
) {
  yield* placing ?? Effect.void;
  for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt += 1) {
    const current = yield* accountsOf(suite);
    const label = byIdentity
      ? namedFor(
          trial.identity,
          secret,
          given,
          Object.keys(onOf(trial)).length,
          yield* namesTaken(suite)
        )
      : trial.account;
    yield* refuseConflict(
      personConflict(current, label, trial.identity.id, site),
      given
    );
    // A key nobody named keeps connect's placeholder for who it is, named as the account is
    // rather than with the provisional name a link starts with.
    const record = {
      ...trial,
      account: label,
      identity: unnamedIdentity(trial)
        ? { ...trial.identity, name: label }
        : trial.identity,
    };
    const stored = current.find((one) => one.account === label);
    const relinked = existing?.account === label;
    // Another account under this name, or the account linked again removed meanwhile.
    if ((stored !== undefined) !== relinked) {
      return yield* meanwhile();
    }
    const written =
      stored === undefined
        ? yield* createAccount(withNewAccountId(record))
        : Option.isSome(
            yield* modifyAccount(stored, (latest) =>
              JSON.stringify(latest) === JSON.stringify(existing)
                ? Option.some(keepingGiven(record, withoutTheirs(latest)))
                : Option.none()
            )
          );
    if (written) {
      if (existing !== undefined) {
        yield* letGoOfTheirs(existing);
      }
      return { first: current.length === 0, record };
    }
    if (stored !== undefined) {
      return yield* meanwhile();
    }
  }
  return yield* meanwhile();
});

/**
 * A key already in the store, of a suite whose key only its owner reads, is sent only for its
 * owner: the page connects such a key by pasting it, which sends what the person typed (`fresh`).
 */
const storedKeyForOwner = Effect.fnUntraced(function* storedKeyForOwner(
  given: Service,
  suite: string,
  fresh: boolean
) {
  if (fresh || (yield* mayUseKeyOf(yield* membersOf(suite)))) {
    return;
  }
  const log = yield* EvlogLogger;
  log.set({ connect: { refused: "stored_key_not_owner", service: given.id } });
  return yield* signInFailed(
    "key",
    say("keys.stored-owner-only", { service: nameOf(given) })
  );
});

export const link = (
  input: typeof linkKey.input.Type,
  options: LinkOptions = {}
) =>
  Effect.gen(function* linkKeyHandler() {
    const log = yield* EvlogLogger;
    const given = yield* findForStart(input.service);
    const suite = suiteOf(given);
    const name = suiteName(given);
    if (signsIn(given) || given.auth.type === "web_session") {
      return yield* signInFailed(
        "not_set_up",
        say("keys.signs-in", { service: nameOf(given) })
      );
    }
    yield* judged(given, options);
    const keptAs = yield* givenKey(input.secret);
    yield* storedKeyForOwner(given, suite, options.fresh === keptAs);
    const others = yield* accountsOf(suite);
    const byIdentity =
      options.nameByIdentity === true && input.account === undefined;
    const asked = yield* askedName(suite, input.account, byIdentity);
    log.set({ connect: { account: asked, service: given.id } });
    const existing = others.find((record) => record.account === asked);
    // Replace key never makes the account again under its old name: gone meanwhile, refused.
    yield* stillThere(options.replacing === true, existing);
    const account = asked;
    yield* stillFree(input.secret, suite, account);
    const site = yield* siteOf(
      given,
      account,
      existing,
      input.site,
      yield* ownPlace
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
    // The suite's services that take the key too, only at origins it was approved for: any may show
    // that it works, and it turns on those the person did not leave out of the account.
    const takers = (yield* turnedOnTogether(given, options)).filter(
      (member) =>
        approved === undefined ||
        destinationsOf(member).every((origin) => approved.includes(origin))
    );
    const together = takers.filter(({ id }) => !isLeftOut(existing, id));
    const user = yield* userOf(service, input.user ?? existing?.user);
    const kept = yield* fieldsOf(service, input.fields, existing);
    const at = yield* now;
    const trial: AccountRecord = {
      account,
      began_at: at,
      connected_at: existing?.connected_at ?? at,
      key_revision: crypto.randomUUID(),
      identity: existing?.identity ?? {
        id: unnamedId(input.secret),
        name: account,
      },
      ...identityBinding(service),
      ...(existing?.labels === undefined ? {} : { labels: existing.labels }),
      ...pageMarkOf(options.onPage === true),
      ...vaultItemOf(options.fromVault),
      ...takenOverOf(options, input.secret),
      ...namedBy(
        existing,
        !byIdentity && (options.named ?? input.account !== undefined)
      ),
      on: {
        ...(existing === undefined ? {} : onOf(existing)),
        ...Object.fromEntries(
          together.map((member) => [member.id, boundOf(member)])
        ),
        [service.id]: boundOf(service),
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
    const tried = yield* whoseKey(service, trial, takers);
    const placed = yield* placeAccount(
      {
        ...(yield* keyed(existing, trial, given, together, options)),
        checked_at: at,
        ...tried,
      },
      {
        byIdentity,
        existing,
        given,
        placing: options.placing,
        secret: input.secret,
        site,
        suite,
      }
    );
    // From now on the key goes only to the services that take it, at this site and these origins.
    // A key this call kept from a paste, or one connect kept before, keeps the mark that it is
    // connect's.
    const keptByConnect =
      options.fresh === keptAs ||
      Option.exists(
        yield* bindings.get(keptAs),
        (bound) => bound.kept === true
      );
    yield* bindKey(
      keptAs,
      given.id,
      site,
      [service, ...takers].flatMap(destinationsOf),
      keptByConnect
    );
    if (placed.first) {
      yield* setDefault(suite, placed.record.account);
    }
    yield* announceConnected(name, placed.record, at);
    return yield* publicAccount(placed.record);
  });

/**
 * Before a declared service's account is linked to a key kept by reference: refused for a one_time
 * key, which keeps no account and is given by pasting it, and for a key whose shape the declaration
 * states when the one named has another. A key that cannot be read is refused by the link itself.
 */
const declaredLinkRefused = Effect.fnUntraced(function* declaredLinkRefused(
  serviceId: string,
  reference: string
) {
  const declared = yield* acceptedFor(serviceId);
  if (declared === undefined) {
    return;
  }
  const said = nameOf({ id: serviceId });
  if (declared.entry.kind === "one_time") {
    return yield* signInFailed(
      "key",
      say("declared.one-time-link", { service: said })
    );
  }
  const name = keyName(reference);
  if (declared.entry.value === undefined || name === undefined) {
    return;
  }
  const value = yield* (yield* TokenStore)
    .read(name)
    .pipe(
      Effect.mapError(() => signInFailed("store", say("declared.not-kept")))
    );
  if (
    Option.isSome(value) &&
    !fitsValue(declared.entry.value, Redacted.value(value.value))
  ) {
    return yield* signInFailed(
      "key",
      say("declared.not-shaped", { service: said })
    );
  }
});

/** Asks when the key an account was just given ends, once nothing holds the account any more. */
export const endOf = (id: string, account: string) =>
  Effect.gen(function* asked() {
    const service = yield* findForStart(id);
    const record = yield* accountAt(suiteOf(service), account);
    yield* noteKeyEnd(atSite(service, record.site), record);
  }).pipe(
    // Swallowed on purpose: the key is linked, whatever became of the account or service since.
    Effect.ignore
  );

export const linkKeyLive = implement(linkKey, (input) =>
  besideTakeOver(
    input.service,
    findForStart(input.service).pipe(
      Effect.tap(() => declaredLinkRefused(input.service, input.secret)),
      // Nothing is given for the account while its key changes.
      Effect.flatMap((service) =>
        changingLinks(link(input, { onPage: true }), service)
      ),
      Effect.tap((account) => endOf(input.service, account.account)),
      Effect.tap((account) => reconcileReviews(account.service))
    )
  ).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);

/**
 * What a link takes besides the key: the account whose key it replaces, the site, the plain fields
 * and the user, when given.
 */
interface LinkExtras {
  account?: string;
  fields?: Readonly<Record<string, string>>;
  site?: string;
  user?: string;
}

const extrasOf = (input: typeof linkNewKey.input.Type): LinkExtras => {
  const extras: LinkExtras = {};
  if (input.account !== undefined) {
    extras.account = input.account;
  }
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

/**
 * Runs what gives an account another key, and ends the one it held (kept-keys.ts), marked before:
 * a connect stopped in between still deletes it. Nobody renames or removes the account meanwhile.
 */
const replacingKey = <A, E, R>(
  service: Service,
  account: string | undefined,
  /** The key it gets, when that is known: one it holds already stays. */
  next: string | undefined,
  replace: Effect.Effect<A, E, R>
) =>
  account === undefined
    ? replace
    : changingLinks(
        Effect.gen(function* replaced() {
          const before = (yield* accountsOf(suiteOf(service))).find(
            (record) => record.account === account
          )?.secret;
          if (before === undefined || before === next) {
            return yield* replace;
          }
          // Not marked, it stays: the account gets its new key all the same.
          const marked = yield* markLeaving(before).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "the key an account held before stays in the store",
                cause
              ).pipe(Effect.as(false))
            )
          );
          const done = yield* replace.pipe(
            // It stays the account's. A mark left behind is taken off by the next check.
            Effect.tapError(() =>
              endKey(before, marked).pipe(Effect.when(Effect.succeed(marked)))
            )
          );
          yield* endKey(before, marked);
          return done;
        }),
        service
      );

/** A key the person pasted on the page. */
const PASTED = { onPage: true } as const;

/**
 * Keeps a pasted key and connects it: the page's one step for a key, declared or not. `from`
 * is for one connect took from the person's vault (vault-keys.ts): no paste of theirs stands for it.
 */
export const pasteNew = (
  service: Service,
  input: typeof linkNewKey.input.Type,
  from: Pick<
    LinkOptions,
    "allowed" | "fromVault" | "onPage" | "takenOver"
  > = PASTED
) =>
  Effect.gen(function* pasteNewKey() {
    const store = yield* TokenStore;
    const extras = extrasOf(input);
    // A key that replaces one account's (Replace key, Reconnect) keeps to that account while it
    // is there: link refuses it once the account is gone (stillThere), on both paths below, and
    // connect's identity check holds it to that account's person (placeAccount).
    const replacing = extras.account !== undefined;
    // A key saved on the page before, and never connected: connected now as it is.
    if (input.key === undefined) {
      const saved = `secret://${savedKeyName(service.id)}`;
      return yield* replacingKey(
        service,
        extras.account,
        saved,
        link(
          { ...extras, secret: saved, service: service.id },
          { ...from, nameByIdentity: true, replacing }
        )
      );
    }
    const name = keptKeyName(suiteOf(service));
    // The name is reserved first: no other call uses it until this one binds or releases it.
    if (!(yield* reserveKey(name, service.id))) {
      return yield* signInFailed("store", say("keys.not-kept"));
    }
    const secret = `secret://${name}`;
    // A key that does not connect is taken out of the store again; the person pastes it again. One
    // an account holds by now stays, whatever failed after the account was saved.
    const takeBack = Effect.gen(function* takeBack() {
      // Only while still reserved, which nobody else can use, and never a key an account
      // holds; the reservation is held until the key is gone, then released.
      const reserved = yield* isReserved(name);
      const held = (yield* accountsOf()).some(
        (record) => record.secret === secret
      );
      if (reserved && !held) {
        yield* store.remove(name);
        yield* releaseKey(name);
      }
    }).pipe(Effect.ignore);
    const written = yield* store
      .write(name, Redacted.make(input.key), Option.none())
      .pipe(
        Effect.mapError(() => signInFailed("store", say("keys.store-refused"))),
        // Its answer may be all that was lost: what may be in the store goes first, then the name.
        Effect.onError(() => takeBack)
      );
    if (!written) {
      yield* releaseKey(name).pipe(Effect.ignore);
      return yield* signInFailed("store", say("keys.store-refused"));
    }
    let placing = false;
    return yield* replacingKey(
      service,
      extras.account,
      secret,
      link(
        { ...extras, secret, service: service.id },
        {
          ...from,
          fresh: name,
          nameByIdentity: true,
          placing: Effect.sync(() => {
            placing = true;
          }),
          replacing,
          keepsOut: replacing,
        }
      )
    ).pipe(
      // Replacing one account's key with one the service names someone or something else for (a
      // DNS token listing another zone first): said of accounts, not people, with what to do.
      Effect.mapError((failure) =>
        extras.account !== undefined &&
        failure._tag === "SignInFailed" &&
        failure.kind === "wrong_person"
          ? signInFailed(
              "wrong_person",
              say("keys.other-account", { service: nameOf(service) })
            )
          : failure
      ),
      // Broken off while the account was written, that write may still arrive: its key stays, with
      // the name reserved. A refusal, and any end before that, is known to have left no account.
      Effect.onError((cause) =>
        placing && (Cause.hasDies(cause) || Cause.hasInterrupts(cause))
          ? Effect.void
          : takeBack
      )
    );
  });

/** A key whose copy's name holds one connect did not write, which the person did not say to replace. */
const keptElsewhere = () =>
  signInFailed("kept_elsewhere", say("declared.kept-elsewhere"));

/** A copy that could not be kept, said without its name. */
const notKept = () => signInFailed("store", say("declared.not-kept"));

/** What a copy that could not be written is said as: never its name. */
const copyRefused = (put: string) =>
  put === "kept_elsewhere" ? keptElsewhere() : notKept();

/** A declared one_time key: kept only as its copy, unchecked, with no account. */
const givenOnce = Effect.fnUntraced(function* givenOnce(
  service: Service,
  handover: Handover,
  key: string | undefined,
  replace: string | undefined
) {
  if (key === undefined) {
    return yield* signInFailed(
      "key",
      say("declared.paste-it", { service: nameOf(service) })
    );
  }
  const given = yield* giveOnce(
    service,
    handover,
    Redacted.make(key),
    replace
  ).pipe(Effect.mapError(notKept));
  if (given.result !== "written" && given.result !== "same") {
    return yield* copyRefused(given.result);
  }
  if (Option.isNone(given.at)) {
    return yield* notKept();
  }
  return { given_at: given.at.value, service: service.id };
});

/** Whether a pasted key leaves the service it names off (askedWithout), as the account stands now. */
const pasteLeavesOff = Effect.fnUntraced(function* pasteLeavesOff(
  service: Service,
  { account, key }: typeof linkNewKey.input.Type
) {
  if (account === undefined || key === undefined) {
    return false;
  }
  const record = (yield* accountsOf(suiteOf(service))).find(
    (each) => each.account === account
  );
  const takers = yield* turnedOnTogether(service, {});
  const asked = yield* askedWithout(
    record,
    service,
    takers.filter(({ id }) => !isLeftOut(record, id))
  );
  return asked !== undefined;
});

/** After a key left the service it names off: its end and copies are those of what the account has on. */
const settleOthers = Effect.fnUntraced(function* settleOthers(
  service: Service,
  { account, services: on }: { account: string; services: readonly string[] }
) {
  const says = (yield* membersOf(suiteOf(service))).find(
    (member) => on.includes(member.id) && asksKeyEnd(member)
  );
  if (says !== undefined) {
    yield* endOf(says.id, account);
  }
  yield* moveSiblings(suiteOf(service)).pipe(Effect.mapError(notKept));
});

/**
 * A secret connect may not read under the copy's one name: no paste replaces it, and nothing is
 * written or deleted. Whoever runs the server removes it first.
 */
const readableCopy = Effect.fnUntraced(function* readableCopy(
  handover: Handover | undefined
) {
  if (
    handover !== undefined &&
    !perAccountCopy(handover) &&
    (yield* keptAccess(handover.secret)) === "forbidden"
  ) {
    return yield* signInFailed(
      "kept_elsewhere",
      say("declared.kept-unreadable")
    );
  }
});

/** The account's key is kept as for any key; then its copy where the declaration says. */
const copyPaste = Effect.fnUntraced(function* copyPaste(
  service: Service,
  account: string,
  consent: string | undefined
) {
  const put = yield* accountAt(suiteOf(service), account).pipe(
    Effect.flatMap((record) =>
      consented(service, record.account, consent).pipe(
        Effect.flatMap((replace) => copyPasted(service, record, replace))
      )
    ),
    Effect.mapError(notKept)
  );
  // A copy kept only on the person's allow waits for the Allow page: the key is kept all the same.
  if (put !== "written" && put !== "same" && put !== "awaits_allow") {
    return yield* copyRefused(put);
  }
});

/**
 * The account whose key a paste replaces, by its stored name from here on. One the person did not
 * name is the account a round made of the kept key, when they had just said to replace that key.
 */
const forAccount = Effect.fnUntraced(function* forAccount(
  service: Service,
  given: typeof linkNewKey.input.Type,
  takesKept: boolean
) {
  if (given.account !== undefined) {
    const account = yield* accountFor(suiteOf(service), given.account);
    return { ...given, account };
  }
  const attempts = yield* DeclaredAttempts;
  const consent = takesKept ? given.replace : undefined;
  const made =
    consent === undefined
      ? undefined
      : (yield* accountsOf(suiteOf(service))).find(holdsTakenOver);
  if (consent === undefined || made === undefined) {
    return given;
  }
  // Their yes ran out: the page asks again, and shows the account by then.
  if (Option.isNone(yield* attempts.consentFor(consent, service.id))) {
    return yield* keptElsewhere();
  }
  return { ...given, account: made.account };
});

/**
 * Why a pasted key was refused, for whoever reads the log: the id of what connect said, and of what
 * it says the service's answer meant. Both are connect's own; nothing the person gave is in them.
 */
const noteRefusal = Effect.fnUntraced(function* noteRefusal(
  failure: SignInFailed | UnknownService
) {
  if (failure._tag !== "SignInFailed" || failure.said === undefined) {
    return;
  }
  const { args, id } = failure.said;
  const { meant } = args;
  const log = yield* EvlogLogger;
  log.set({
    connect: {
      refused: id,
      ...(Predicate.isObject(meant) && { refused_as: meant.id }),
    },
  });
});

export const linkNewKeyLive = implement(linkNewKey, (given) =>
  besideTakeOver(
    given.service,
    Effect.gen(function* linkNewKeyHandler() {
      const service = yield* findForStart(given.service);
      const declared = yield* acceptedFor(service.id);
      const input = yield* forAccount(
        service,
        given,
        declared?.entry.takes_kept === true
      );
      // A one_time key is no account's, so nothing of an account decides about it.
      const isOff =
        declared?.entry.kind !== "one_time" &&
        (yield* pasteLeavesOff(service, input));
      // A service that stays off keeps no copy of the key.
      const handover = isOff ? undefined : declared?.handover;
      // The person's yes, as a consent connect gave for one copy's name: used once, for it alone.
      const consent = input.replace;
      // A key whose shape the declaration states is refused, before anything is kept, when it has
      // another: a wrong paste, never a caller that means it.
      if (
        declared !== undefined &&
        input.key !== undefined &&
        !fitsValue(declared.entry.value, input.key)
      ) {
        return yield* signInFailed(
          "key",
          say("declared.not-shaped", { service: nameOf(service) })
        );
      }
      yield* readableCopy(handover);
      if (declared?.entry.kind === "one_time" && handover !== undefined) {
        return yield* givenOnce(
          service,
          handover,
          input.key,
          yield* consented(service, "", consent).pipe(Effect.mapError(notKept))
        );
      }
      // A copy whose one name holds a key connect did not write: nothing is kept until the person
      // says to replace it.
      const may =
        handover === undefined ||
        (yield* mayPaste(service, input.account, consent).pipe(
          Effect.mapError(notKept)
        ));
      if (!may) {
        return yield* keptElsewhere();
      }
      const account = yield* pasteNew(service, input);
      // Left out, or taken back meanwhile: then nobody was asked about its copy, which follows later.
      if (isOff || !account.services.includes(service.id)) {
        yield* settleOthers(service, account);
        return account;
      }
      yield* endOf(service.id, account.account);
      if (handover !== undefined) {
        yield* copyPaste(service, account.account, consent);
      }
      return account;
    })
  ).pipe(
    Effect.tapError(noteRefusal),
    Effect.tap(() => deliverAll().pipe(Effect.ignore))
  )
);
