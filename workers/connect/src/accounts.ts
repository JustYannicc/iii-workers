/* oxlint-disable max-classes-per-file, no-redeclare -- two small services the account records depend on; a schema and its type share a name. */
// Services and accounts as records: which exist, which account a call means, and what changes
// when an account is connected or starts needing a person.
import { createHash, randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  Effect,
  Option,
  Result,
  Schema,
  SchemaGetter,
  Semaphore,
  Struct,
} from "effect";
import type { Types } from "effect";
import { sayOnChange } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  amazonName,
  awaitsHashing,
  customerOf,
  DeviceGrants,
  hashedRecord,
  holdsOpaque,
  namesDevice,
  opaqueId,
  personMatcher,
} from "./amazon-identity.ts";
import type { Customer } from "./amazon-identity.ts";
import { agentsSuiteOf, apartOf, appSuite, isForAgents } from "./apart.ts";
import { switchOnAt } from "./api-off.ts";
import { isBeingRemoved } from "./being-removed.ts";
import { CheckRetry, missedRead } from "./check-retry.ts";
import { canConnect } from "./connection-status.ts";
import {
  Account,
  AccountLabel,
  AccountNotFound,
  amazonDomain,
  isAmazon,
  Service,
  ServiceId,
  UnknownService,
} from "./contracts.ts";
import type { AccountEvent } from "./contracts.ts";
import { credentialOf } from "./credential-parts.ts";
import { displayName, emailOf, titleOf } from "./display-name.ts";
import { accountEnds } from "./ends.ts";
import { signInFailed } from "./failures.ts";
import { checkSoon } from "./first-checks.ts";
import type { Identity } from "./identity-filter.ts";
import { freeName, isOwnLabel } from "./own-label.ts";
import { isOwnId, SeesOwn, withOwn } from "./own-services.ts";
import { rereadPages } from "./pages-reread.ts";
import {
  bestToProve,
  isDoubted,
  isMissed,
  isRed,
  proofOf,
  provedAt,
  troubleOf,
  worksWithoutSecret,
} from "./proof.ts";
import { collection, presentIn } from "./records.ts";
import { SaidSpec } from "./said-spec.ts";
import {
  EARLIER,
  forgetService,
  fromSaying,
  knowService,
  knowServices,
  say,
  sayingOf,
} from "./said.ts";
import type { Said } from "./said.ts";
import { choiceAfter, keptChoice } from "./service-choice.ts";
import { clearSiteIcon, storeRegistration } from "./site-icon-records.ts";
import { atSite, identityAddress, placeOf, siteRefusal } from "./sites.ts";
import type { Place } from "./sites.ts";
import { eventIdOf, withStatusId } from "./status-id.ts";
import { readReason, StoredReason, writeReason } from "./stored-said.ts";

/** The address a person's browser reaches this engine's http worker at, without a trailing slash. */
export class PublicUrl extends Context.Service<
  PublicUrl,
  {
    readonly get: Effect.Effect<string>;
    /** The tailnet_url setting as given; empty when unset, connect's place being public_url's. */
    readonly tailnet: Effect.Effect<string>;
  }
>()("connect/PublicUrl") {}

/** Tells the rest of the engine that an account changed (`connect::accounts::on-changed`). */
export class Announce extends Context.Service<
  Announce,
  { readonly send: (event: AccountEvent) => Effect.Effect<void> }
>()("connect/Announce") {}

/** What the account functions below need. */
export type AccountsEnv = IIIWorker | PublicUrl | Announce;

/** The address a person's browser reaches this engine at. */
export const publicUrl = PublicUrl.use((url) => url.get);

/** The tailnet_url setting, read where publicUrl is so no module needs the settings to judge a site. */
export const tailnetUrl = PublicUrl.use(
  (url) => url.tailnet ?? Effect.succeed("")
);

/**
 * An account as connect keeps it: what anyone may see, plus the OAuth client its grant belongs
 * to and, for each service turned on, the API origin it was turned on for, the only place its
 * token is sent. `service` is the suite the account belongs to.
 */
const RecordFields = {
  ...Struct.omit(Account.fields, [
    "apis_off",
    "default",
    "sign_in_url",
    "services",
    "labels",
    "last_error",
    "reason",
    "trouble",
    "named",
    // Worked out for each answer, never stored.
    "display_name",
    "site_blocked",
    "identity_unknown",
    "key_unchecked",
    "inputs_ahead",
    "inputs_asked",
    "check_pending",
    "check_ended",
    "not_confirmed",
    "ends",
    "proof",
    "proved_at",
  ]),
  // When the person last signed in or gave the key, which no renewal of a sign-in moves; a renewed
  // key (key-renewal.ts) is a new one, and begins with its renewal. What a life counted in
  // days counts from. An older connect ignores both, and drops them when it writes the record back.
  began_at: Schema.optionalKey(Schema.String),
  // When the refresh token stops, where the service says so in its token answer.
  refresh_ends_at: Schema.optionalKey(Schema.String),
  // When its key ends, as the service said (auth.ends, key-end.ts).
  key_ends_at: Schema.optionalKey(Schema.String),
  // The key a renewal was asked for, by its fingerprint: never asked again for that one. Without
  // `settled` what became of it is not known, and its answer may be lost (key-renewal.ts).
  key_renewal: Schema.optionalKey(
    Schema.Struct({
      key: Schema.String,
      settled: Schema.optionalKey(Schema.Literal(true)),
    })
  ),
  // Each renewal gives the refresh token a new life, so it has no end while connect renews it.
  refresh_rolls: Schema.optionalKey(Schema.Literal(true)),
  // When the service last refused to renew it while its access token still worked: it stops at
  // expires_at, unless a later renewal is taken.
  renewal_refused_at: Schema.optionalKey(Schema.String),
  // The inputs a request was refused for want of, each as service:name with the declared path that
  // request went to, until the person gives it or lets it go. An older connect ignores it, and
  // drops it when it writes the record back: the next refused request asks again.
  inputs_asked: Schema.optionalKey(
    Schema.Array(Schema.Struct({ input: Schema.String, path: Schema.String }))
  ),
  // What the person is asked for ahead of any request, and what they gave for one person, each until
  // a time (inputs-ahead.ts). An older connect ignores it, says that the input is not given, and
  // drops it when it writes the record back: a newer one finds the value in its list and deletes it
  // (inputs-kept.ts).
  inputs_ahead: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        for: Schema.optionalKey(
          Schema.Struct({ id: Schema.String, name: Schema.String })
        ),
        given: Schema.optionalKey(Schema.Literal(true)),
        input: Schema.String,
        // For one person: the key the account had when it was asked, by its fingerprint
        // (inputs-key.ts).
        key: Schema.optionalKey(Schema.String),
        refused: Schema.optionalKey(Schema.Literal(true)),
        until: Schema.String,
      })
    )
  ),
  // Set once the person chose the account's stored name; a record from before, or one under the
  // name connect gave it, has none.
  named: Schema.optionalKey(Schema.Literal(true)),
  // Rename kept only the label. The page still needs to cover it when the screen is shared.
  from_email: Schema.optionalKey(Schema.Literal(true)),
  client_id: Schema.optionalKey(Schema.String),
  // The operator's client it signed in with, by connect's ref (oauth-clients.ts): renewed with that
  // client alone. Absent for a client the worker registered itself, and on a record from before
  // refs, which is bound by its client_id instead. An older connect ignores it, and drops it when
  // it writes the record back: the account is then bound by its client_id, the same client.
  client_ref: Schema.optionalKey(Schema.String),
  // The origin of the suite's identity address, when it has one of its own (identity.url or confirm_url).
  identity_origin: Schema.optionalKey(Schema.String),
  // Where the sign-in was made: the issuer and token endpoint its refresh token goes back to.
  signed_in_at: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  on: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  // For each service in left_out, a random id of the time the person took it out: a sign-in still
  // open tells by it whether that was before or after it began (service-choice.ts). A service left
  // out by a connect from before has none. An older connect ignores them, and drops them when it
  // writes the record back: what is left out stays so.
  left_out_marks: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String)
  ),
  // For an Identity Center sign-in: the region Identity Center lives in, beside the site.
  region: Schema.optionalKey(Schema.String),
  // For an Amazon device sign-in: the hosts its token was connected for. A request's site must be
  // one of them as well as one the description lists now.
  sites: Schema.optionalKey(Schema.Array(Schema.String)),
  // Records written before suites: one service, one origin.
  origin: Schema.optionalKey(Schema.String),
  // The name the person gave it with Rename. Its sign-in, its inputs, the copies other workers read
  // and a website's session are kept under `account`, so that stays and only what is shown changes.
  title: Schema.optionalKey(Schema.String),
  // For a web account: when web-sessions last checked it, by its own clock, so an older state of
  // web-sessions' never overwrites a newer one.
  web_checked_at: Schema.optionalKey(Schema.String),
  // For a web account that needs its person: web-sessions still looks at it again by itself, so it
  // may come back without them. An older connect ignores it, and drops it when it writes the record
  // back: the next list says it.
  web_looks_again: Schema.optionalKey(Schema.Literal(true)),
  // For a web account: since when web-sessions could not finish a check of it, by its own clock. An
  // older connect ignores it, and drops it when it writes the record back: the next list says it.
  web_missed_since: Schema.optionalKey(Schema.String),
  // Only the website stores the link. App names can change and be reused.
  web_app: Schema.optionalKey(
    Schema.Struct({
      service: Schema.String,
      account_id: Schema.String,
    })
  ),
  // The opening that created this row, for as long as no other was started for it: only that one can
  // take the row back, and only while it is the open one does Cancel end the account (web-open.ts).
  web_start: Schema.optionalKey(Schema.String),
  // Keep the keeper's sign-in id until the reconnect ends. Older keepers give no id.
  web_pending: Schema.optionalKey(
    Schema.Union([Schema.Literal(true), Schema.String])
  ),
  // For a web account: the sign-in web-sessions keeps because the site could not confirm it
  // (web-kept.ts). An older connect ignores it, and drops it when it writes the record back: the
  // next list says it.
  web_kept: Schema.optionalKey(
    Schema.Struct({
      checking_until: Schema.optionalKey(Schema.String),
      since: Schema.String,
    })
  ),
  // For a web account: the sign-in open in a tab of iii's browser (web-open.ts).
  web_open: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      // It is the one that made the account (web-open.ts).
      made: Schema.optionalKey(Schema.Literal(true)),
      tab: Schema.optionalKey(Schema.String),
      until: Schema.optionalKey(Schema.String),
    })
  ),
  // For a web account: when connect first told a keeper where its session is kept. Until then
  // no state connects it, so a state read before an account was removed cannot connect the one
  // made under its name since.
  web_session_at: Schema.optionalKey(Schema.String),
  // The account's own id, a random UUID made when its record is first written and kept through
  // renames and sign-ins again: what a worker keys a cache on. A record from before has none until
  // it is next read or written. An older connect ignores it: a connect from before ids that
  // rewrites the account drops it, and a new one is made.
  account_id: Schema.optionalKey(Schema.String),
  // The id of its status, made anew whenever that changes (status-id.ts): what an event about it is
  // called by. An older connect ignores it, and drops it when it writes the record back: the next
  // write makes one.
  status_id: Schema.optionalKey(Schema.String),
  // Which write of a sign-in's grant (its generation, grant.ts) this record was saved with: the
  // grant under the account's name is its own while the two match. An older connect ignores it.
  grant_generation: Schema.optionalKey(Schema.String),
  // Set when identity.id holds the opaque id of a vendor's account number rather than the number
  // (an Amazon device sign-in: amazon-identity.ts). identity.id stays a non-empty string, so an
  // older connect still reads the record; it ignores the mark, and drops it when it writes the
  // record back.
  identity_hashed: Schema.optionalKey(Schema.Literal(true)),
  // Set when the sign-in or key that made this credential began on connect's own page in the
  // console (an attempt's link, sign-in-here, the page's key functions, an import), or when a
  // person allowed its delivery on the Allow page and the declaration took it over. Only such an
  // account's credential becomes a declared copy. An older connect ignores it, and drops it when
  // it writes the record back: the account then needs one sign-in from the page.
  begun_on_page: Schema.optionalKey(Schema.Literal(true)),
  // The key's reference, when connect took the key over from where it was kept before
  // (declared-takeover.ts): the declaration said it may, so its copy is written as a pasted key's
  // is. Another key for the account leaves it out. An older connect ignores it, and drops it when it
  // writes the record back.
  taken_over: Schema.optionalKey(Schema.String),
  // The item of the person's password vault an agent connected it with, by the name it had then
  // (vault-keys.ts): connect's own page alone is told. A key the person gives or a new sign-in
  // leaves it out; a rename keeps it, and so does a key the service renewed by itself. An older
  // connect ignores it, and drops it when it writes the record back.
  from_vault: Schema.optionalKey(Schema.Struct({ item: Schema.String })),
  // A fresh id on every link, even when the same reference is picked again. Older records
  // have none until their owner reads the key. Older versions ignore it.
  key_revision: Schema.optionalKey(Schema.String),
  // For a key whose service says nobody's name (its identity is connect's own, unnamedIdentity):
  // when a request with it first went through, or the service gave a client its token as it was
  // linked, the only signs such a key works. Absent, nothing has shown it works yet. A key pasted
  // again starts without it. An older connect ignores it, and
  // drops it when it writes the record back: the key then reads as not checked until it is used.
  key_worked_at: Schema.optionalKey(Schema.String),
  // When a real call to the service last went through with this credential (proof.ts). A new sign-in
  // or key starts without it. An older connect ignores it, and drops it when it writes the record.
  proved_at: Schema.optionalKey(Schema.String),
  // For a key several services share: when a request to each last went through, noted once a day. One
  // of them refusing its check then says nothing of the key. An older connect ignores it.
  used_at: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  // For services whose API is switched on at the provider (api.switch): what each API, by its name,
  // last answered, and when it was asked. A new sign-in may be another app's, and starts without it.
  // An older connect ignores it, and drops it when it writes the record: they are asked again.
  api_states: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        at: Schema.String,
        off: Schema.optionalKey(Schema.Literal(true)),
      })
    )
  ),
  // When a worker's request last went through after a check had not (accounts.ts's keyWorked): for a
  // day such a check's refusal says nothing of the account. An older connect ignores it.
  overruled_at: Schema.optionalKey(Schema.String),
  // The first time the service said no to a check or a renewal since anything last worked
  // (proof.ts): one no can pass, so only a second, minutes later, counts. `account` when it refused
  // the account, `credential` when it said it does not know the key, `renewal_403` when the token
  // endpoint answered a renewal with a 403 that names no error that ends it, `renewal` when it
  // refused one in another way, which counts only once it does after a day. `key_at` is when it first
  // refused the key itself, where it had refused the account before. An older connect ignores
  // either, and starts over.
  first_no: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String,
      key_at: Schema.optionalKey(Schema.String),
      of: Schema.Literals(["account", "credential", "renewal", "renewal_403"]),
    })
  ),
  // For a sign-in for agents (agents-account.ts): the account_id of the account it goes with, and
  // the services whose tools it was made for, each with the whole address of its tools then. An older
  // connect drops both when it writes the record back: it then belongs to no account, no tool is
  // called with it, and the next check ends it.
  with_account: Schema.optionalKey(Schema.String),
  tools_for: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  // How many checks that cost something were made since anything last worked, the one as its key was
  // given among them (check.ts).
  paid_checks: Schema.optionalKey(Schema.Int),
  check_retry: Schema.optionalKey(CheckRetry),
};

/** A record as connect works with it: why it needs a person, and why its last check failed, as phrases. */
const KeptRecord = Schema.Struct({
  ...RecordFields,
  last_error: Schema.optionalKey(SaidSpec),
  reason: Schema.optionalKey(SaidSpec),
});

/**
 * A record as it is stored: each reason as connect's sentence, which a connect of before phrases
 * reads as it always did, with its phrase beside it, which this one reads (stored-said.ts).
 */
const StoredRecord = Schema.Struct({
  ...RecordFields,
  last_error: Schema.optionalKey(StoredReason),
  last_error_said: Schema.optionalKey(StoredReason),
  reason: Schema.optionalKey(StoredReason),
  reason_said: Schema.optionalKey(StoredReason),
});

const readRecord = ({
  last_error: lastError,
  last_error_said: lastErrorSaid,
  reason,
  reason_said: reasonSaid,
  ...rest
}: typeof StoredRecord.Type): typeof KeptRecord.Encoded => {
  const kept: Types.Mutable<typeof KeptRecord.Encoded> = rest;
  const failed = readReason(lastError, lastErrorSaid);
  // Older versions counted a silent store as a completed check. Its timestamp
  // cannot tell us when the account last worked.
  if (
    rest.status === "connected" &&
    failed !== undefined &&
    missedRead(failed)
  ) {
    kept.check_retry = { attempts: 0, next: 0, early: false, store: true };
    delete kept.checked_at;
  } else if (failed !== undefined) {
    kept.last_error = failed;
  }
  const why = readReason(reason, reasonSaid);
  if (why !== undefined) {
    kept.reason = why;
  }
  return kept;
};

const writeRecord = ({
  last_error: lastError,
  reason,
  ...rest
}: typeof KeptRecord.Encoded): typeof StoredRecord.Type => {
  const stored: Types.Mutable<typeof StoredRecord.Type> = rest;
  if (lastError !== undefined) {
    const { said, text } = writeReason(lastError);
    stored.last_error = text;
    stored.last_error_said = said;
  }
  if (reason !== undefined) {
    const { said, text } = writeReason(reason);
    stored.reason = text;
    stored.reason_said = said;
  }
  return stored;
};

export const AccountRecord = StoredRecord.pipe(
  Schema.decodeTo(KeptRecord, {
    decode: SchemaGetter.transform(readRecord),
    encode: SchemaGetter.transform(writeRecord),
  })
);
export type AccountRecord = typeof AccountRecord.Type;

/**
 * What a record written now says of the person's names for it: a name once chosen stays chosen
 * through every sign-in again, as does the title Rename gave it, and a new account's is chosen when
 * whoever started it gave the name, rather than connect (main, or a label taken from the identity).
 */
export const namedBy = (
  existing: Pick<AccountRecord, "named" | "title" | "from_email"> | undefined,
  given: boolean
): Pick<AccountRecord, "named" | "title" | "from_email"> => {
  const names: Types.Mutable<
    Pick<AccountRecord, "named" | "title" | "from_email">
  > = {};
  if (existing?.named === true || (existing === undefined && given)) {
    names.named = true;
  }
  if (existing?.title !== undefined) {
    names.title = existing.title;
  }
  if (existing?.from_email === true) {
    names.from_email = true;
  }
  return names;
};

/** What an account is called in a sentence for its person: the name they gave it, else its own. */
export const calledOf = (
  record: Pick<AccountRecord, "account" | "title">
): string => record.title ?? record.account;

/** The page's mark for a record written now: only when what made it began on connect's page. */
export const pageMarkOf = (
  onPage: boolean
): Pick<AccountRecord, "begun_on_page"> =>
  onPage ? { begun_on_page: true } : {};

/** The vault item a record's key was taken from, by its name; nothing for any other key. */
export const vaultItemOf = (
  item: string | undefined
): Pick<AccountRecord, "from_vault"> =>
  item === undefined ? {} : { from_vault: { item } };

/** The suite a service signs in with: the one it names, or itself. */
export const suiteOf = (service: Service): string =>
  service.suite?.id ?? service.id;

/** What people call the sign-in: Google for Gmail, Todoist for Todoist. */
export const suiteName = (service: Service): string =>
  service.suite?.name ?? service.name;

/** The services turned on for an account, each with the API origin it was turned on for. */
export const onOf = (record: AccountRecord): Readonly<Record<string, string>> =>
  record.on ??
  (record.origin === undefined ? {} : { [record.service]: record.origin });

const registry = collection("connect.services", Service);

/**
 * Every service, connect's own among them, for connect itself: what it works out for an account
 * that is stored already, never for an id or a name a caller gave.
 */
const everyService = registry.list.pipe(
  Effect.flatMap(withOwn),
  Effect.tap((all) =>
    Effect.sync(() => {
      knowServices(all);
    })
  )
);

/**
 * connect's registry of services, with connect's own only for whoever may know them (SeesOwn). Everything it reads, writes or removes here tells said.ts which
 * names are registered now, so a phrase naming a service by its id says the name registered under
 * it, and one naming an id nothing is registered under says `a service`.
 */
export const services = {
  get: Effect.fnUntraced(function* get(id: string) {
    if (isOwnId(id)) {
      const all = (yield* SeesOwn) ? yield* everyService : [];
      return Option.fromNullishOr(all.find((service) => service.id === id));
    }
    const found = yield* registry.get(id);
    if (Option.isSome(found)) {
      knowService(found.value);
    } else {
      forgetService(id);
    }
    return found;
  }),
  list: Effect.gen(function* list() {
    const all = yield* everyService;
    return (yield* SeesOwn) ? all : all.filter(({ id }) => !isOwnId(id));
  }),
  remove: (id: string) =>
    registry.remove(id).pipe(
      Effect.tap(() => clearSiteIcon(id)),
      Effect.tap(() =>
        Effect.sync(() => {
          forgetService(id);
        })
      )
    ),
  set: (id: string, service: Service) =>
    storeRegistration(id, service).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          knowService(service);
        })
      )
    ),
  /** Remove only while the description is still `read`, as it was read: whether it was removed. */
  takeIf: (read: Service) =>
    registry
      .takeIf(
        read.id,
        (stored) => JSON.stringify(stored) === JSON.stringify(read)
      )
      .pipe(
        Effect.tap((taken) => (taken ? clearSiteIcon(read.id) : Effect.void)),
        Effect.tap((taken) =>
          Effect.sync(() => {
            if (taken) {
              forgetService(read.id);
            }
          })
        )
      ),
};
const accounts = collection("connect.accounts", AccountRecord);
const defaults = collection(
  "connect.defaults",
  Schema.Struct({ account: AccountLabel, service: ServiceId })
);

export const keyOf = (service: string, account: string) =>
  `${service}:${account}`;

/**
 * The account each title of a suite was first given to, by its id, kept after the account is renamed
 * or removed. A call a person has yet to approve waits as long as they take, and names its account:
 * a title therefore leads calls only to the account that had it first, never to another given it
 * since. `stored` marks the stored name of an account that was removed, which no title leads by, and
 * which a new account may be stored under as before.
 */
const firstGiven = collection(
  "connect.names",
  Schema.Struct({
    account_id: Schema.String,
    name: Schema.String,
    service: ServiceId,
    stored: Schema.optionalKey(Schema.Literal(true)),
  })
);

// One connect keeps the accounts: a title is given and a new account is stored one at a time, so
// neither takes a name the other is taking.
const naming = new Map<string, Semaphore.Semaphore>();
export const whileNaming =
  (service: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const lock = naming.get(service) ?? Semaphore.makeUnsafe(1);
      naming.set(service, lock);
      return lock.withPermit(effect);
    });

export const now = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString())
);

// Keep registration and listing available even when public_url is malformed.
const startUrl = (base: string) => URL.parse(`${base}/connect/start`);

const suiteUrl = (base: string, suite: string) => {
  const url = startUrl(base);
  url?.searchParams.set("suite", suite);
  return url?.href ?? "";
};

/**
 * The link that signs one account in, or, with no account, a new one of the service's under a name
 * nobody in its suite has taken. A new account keeps a name the person gave as `named`.
 */
export const signInUrl = (
  base: string,
  service: string,
  account?: string,
  site?: string,
  named = false,
  /** A renewal of the account: what it has on, nothing more (SignIns.start's `renew`). */
  again = false,
  /** For an Identity Center sign-in: its region, carried with the site. */
  region?: string,
  /** The operator's client to sign in with, by connect's ref (SignIns.start's `clientRef`). */
  client?: string
) => {
  const url = startUrl(base);
  if (url === null) {
    return "";
  }
  url.searchParams.set("service", service);
  if (account === undefined) {
    return url.href;
  }
  url.searchParams.set("account", account);
  if (site !== undefined) {
    url.searchParams.set("site", site);
  }
  if (named) {
    url.searchParams.set("named", "1");
  }
  if (again) {
    url.searchParams.set("again", "1");
  }
  if (region !== undefined) {
    url.searchParams.set("region", region);
  }
  if (client !== undefined) {
    url.searchParams.set("client_ref", client);
  }
  return url.href;
};

/**
 * Whether a sign-in's link or form gave its name, rather than connect: a link made for a name a
 * caller gave says so (`named`), and connect's own form carries the name it suggested
 * (`suggested`), which the person either kept or changed.
 */
export const namedIn = (
  query: Readonly<Record<string, string>>,
  account: string
) =>
  query.named === "1" ||
  (query.suggested !== undefined && query.suggested !== account);

/**
 * Whether signing `existing` in again for these services would ask for more than it has: it does
 * not exist, or one of them is not on for it. A renewal never does (SignIns.start, the start page).
 */
export const renewalWidens = (
  existing: AccountRecord | undefined,
  ids: readonly string[]
): boolean => {
  if (existing === undefined) {
    return true;
  }
  const on = onOf(existing);
  return ids.some((id) => !Object.hasOwn(on, id));
};

/**
 * The link that signs an account in again: a renewal (`again`) through a service it has on, at its
 * site, so it asks for nothing more than the account holds and makes no account once it is gone.
 * Without a service that can renew, the link names the suite and leaves the choice to the person.
 */
export const renewalFor = (
  base: string,
  record: AccountRecord,
  registered: readonly Service[]
) => {
  const on = onOf(record);
  const members = registered.filter(
    (member) =>
      suiteOf(member) === record.service && Object.hasOwn(on, member.id)
  );
  const [renewed] = members
    .flatMap((member) => (canConnect(member) ? [member.id] : []))
    .toSorted();
  return {
    sign_in_url:
      renewed === undefined
        ? suiteUrl(base, record.service)
        : signInUrl(base, renewed, record.account, record.site, false, true),
  };
};

export const linkOf = Effect.fnUntraced(function* linkOf(
  record: AccountRecord
) {
  return renewalFor(yield* publicUrl, record, yield* everyService).sign_in_url;
});

/** Where a service signs in: its issuer and token endpoint, as the description gives them. */
export const signedInAt = (service: Service): string | undefined => {
  if (service.auth.type === "oauth2") {
    return signsInAt(service.auth);
  }
  // An Amazon device renews at api.<domain>: a domain changed since asks the person again.
  if (isAmazon(service)) {
    return `https://api.${amazonDomain(service)}`;
  }
  // Identity Center renews at its OIDC API, which connect alone names, at the account's region.
  return service.auth.type === "client_credentials"
    ? service.auth.token_endpoint
    : undefined;
};

/** Where a sign-in is made: the issuer and, when the description names it, the token endpoint. */
export const signsInAt = (auth: {
  readonly issuer: string;
  readonly token_endpoint?: string;
}): string => `${auth.issuer} ${auth.token_endpoint ?? ""}`.trim();

/** Where an account signs in, as a record's field: a service with a key has none. */
export const signInBinding = (
  service: Service
): { readonly signed_in_at?: string } => {
  const at = signedInAt(service);
  return at === undefined ? {} : { signed_in_at: at };
};

/**
 * Where a sign-in is made, as a person reads it (signsInAt's parts): the issuer, and the token
 * endpoint when the description names one.
 */
export const issuerOf = (at: string | undefined): string => {
  const [issuer, tokens] = (at ?? "").split(" ");
  if (issuer === undefined || !URL.canParse(issuer)) {
    return "nowhere";
  }
  // The whole issuer: two on one host differ by their path.
  return tokens === undefined || tokens === ""
    ? issuer
    : `${issuer} (tokens at ${tokens})`;
};

/** One address a service moved from since an account was connected for it, and where to. */
export interface Move {
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

/**
 * Every way a service has moved since an account was connected for it: its API's origin, and
 * where it signs people in. Empty when nothing moved.
 */
export const movedSince = (
  service: Service,
  record: AccountRecord
): readonly Move[] => {
  const at =
    record.site === undefined
      ? service
      : atSite(service, record.site, record.region);
  const moves: Move[] = [];
  const was = onOf(record)[service.id];
  const current = boundOf(at);
  if (was !== undefined && was !== current) {
    moves.push({ from: was, name: service.name, to: current });
  }
  const signedIn = signedInAt(at);
  if (
    record.signed_in_at !== undefined &&
    signedIn !== undefined &&
    record.signed_in_at !== signedIn
  ) {
    moves.push({
      from: issuerOf(record.signed_in_at),
      name: service.name,
      to: issuerOf(signedIn),
    });
  }
  // Both an identity check and confirmation of a refusal carry the access token.
  const address = identityAddress(at);
  const asks = address === undefined ? undefined : new URL(address).origin;
  if (asks !== undefined && asks !== record.identity_origin) {
    moves.push({
      from: record.identity_origin ?? "nowhere",
      name: `${service.name} (who is signed in)`,
      to: asks,
    });
  }
  return moves;
};

/** Every move of these services, as registered now, since the account was connected. */
export const movedAmong = Effect.fnUntraced(function* movedAmong(
  ids: readonly string[],
  record: AccountRecord
) {
  const moves: Move[] = [];
  for (const id of new Set(ids)) {
    const found = yield* services.get(id);
    if (Option.isSome(found)) {
      moves.push(...movedSince(found.value, record));
    }
  }
  return moves;
});

/**
 * What a person confirms for a set of moves: a digest of every new address, so one value covers
 * them all and travels in a form unchanged.
 */
export const confirmationOf = (moves: readonly Move[]): string =>
  createHash("sha256")
    .update([...new Set(moves.map((move) => move.to))].toSorted().join("\n"))
    .digest("hex")
    .slice(0, 32);

/** The origin a service's tokens may be sent to. */
export const originOf = (baseUrl: string): string => new URL(baseUrl).origin;

/**
 * What an account agrees to when it turns a service on: the API's origin and, for a service whose
 * token also goes to media origins, those too. A media origin added later is one the account has not
 * agreed to send its token to, so the service asks it to sign in again, as a moved base_url does.
 */
export const boundOf = (service: Service): string => {
  const media = (service.api.media_origins ?? []).toSorted();
  const origin = originOf(service.api.base_url);
  return media.length === 0 ? origin : [origin, ...media].join(" ");
};

export const findService = Effect.fnUntraced(function* findService(id: string) {
  const found = yield* services.get(id);
  if (Option.isSome(found)) {
    return found.value;
  }
  const known = yield* services.list;
  return yield* new UnknownService({
    known: known.map((service) => service.id),
    service: id,
  });
});

/** Every service of a suite, connect's own too: for a suite connect knows, not one a caller names. */
export const membersOf = Effect.fnUntraced(function* membersOf(suite: string) {
  const all = yield* everyService;
  return all
    .filter((service) => suiteOf(service) === suite)
    .toSorted((a, b) => a.id.localeCompare(b.id));
});

/** membersOfApp, among services already read. */
export const appMembers = (suite: string, all: readonly Service[]) => {
  const sorted = all
    .filter((service) => appSuite(suiteOf(service)) === suite)
    .toSorted((a, b) => a.id.localeCompare(b.id));
  const own = sorted.filter((service) => suiteOf(service) === suite);
  return own.length > 0 ? own : sorted;
};

/**
 * The services an OAuth app is set for under a suite's name: the suite's own, or, while none of them
 * runs, those of the suites kept apart that sign in through it.
 */
export const membersOfApp = Effect.fnUntraced(function* membersOfApp(
  suite: string
) {
  return appMembers(suite, yield* services.list);
});

/**
 * The suite an id means, for functions that take either: a suite such as google, or any service,
 * which means its suite. Answers the suite and a service of it to name it by.
 */
export const findSuite = Effect.fnUntraced(function* findSuite(
  id: string,
  prefer?: (member: Service) => boolean
) {
  const named = yield* services.get(id);
  if (Option.isSome(named)) {
    return { service: named.value, suite: suiteOf(named.value) };
  }
  const members =
    isForAgents(id) && !(yield* SeesOwn) ? [] : yield* membersOf(id);
  const preferred = prefer === undefined ? undefined : members.find(prefer);
  const service = preferred ?? members[0] ?? (yield* findService(id));
  return { service, suite: suiteOf(service) };
});

/**
 * The suite whose accounts an id means. google-cloud is a suite kept apart and a service's id: while
 * an older worker has that service in Google's own suite, the name still means the suite kept apart,
 * never Gmail's account.
 */
export const suiteOfAccounts = Effect.fnUntraced(function* suiteOfAccounts(
  id: string
) {
  const found = yield* findSuite(id);
  const apart = apartOf(id);
  return apart === undefined || found.suite === id
    ? found
    : {
        service: { ...found.service, suite: { id, name: apart.name } },
        suite: id,
      };
});

/** The suite whose OAuth apps an id means, and a service that signs in through them (membersOfApp). */
export const findAppSuite = Effect.fnUntraced(function* findAppSuite(
  id: string
) {
  const [first] = Option.isSome(yield* services.get(id))
    ? []
    : yield* membersOfApp(id);
  const service = first ?? (yield* findSuite(id)).service;
  return { service, suite: appSuite(suiteOf(service)) };
});

/** How a service is connected: through its own sign-in page, or with a key. */
export const takesOf = (
  service: Service
): "sign_in" | "key" | "mcp" | "mcp_client" | "web" => {
  if (service.auth.type === "mcp") {
    return "mcp";
  }
  if (service.auth.type === "mcp_client") {
    return "mcp_client";
  }
  if (service.auth.type === "web_session") {
    return "web";
  }
  return service.auth.type === "oauth2" ||
    service.auth.type === "aws_identity_center" ||
    service.auth.type === "pin" ||
    service.auth.type === "amazon_device"
    ? "sign_in"
    : "key";
};

/** One sign-in on the page or in a listing: the suite, what people call it, its services. */
export interface SuiteOf {
  readonly suite: string;
  readonly name: string;
  readonly members: readonly Service[];
}

/** Services grouped by the suite they sign in with, by suite id. */
export const suitesOf = (all: readonly Service[]): SuiteOf[] =>
  [...Map.groupBy(all, suiteOf)]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .flatMap(([suite, members]) => {
      const sorted = members.toSorted((a, b) => a.id.localeCompare(b.id));
      const [first] = sorted;
      return first === undefined
        ? []
        : [{ members: sorted, name: suiteName(first), suite }];
    });

/**
 * A service of the account's suite that is turned on for it, from the suite's services, at the
 * account's own address when the service has one per account.
 */
export const pickService = (
  members: readonly Service[],
  record: AccountRecord
): Option.Option<Service> => {
  const on = onOf(record);
  return Option.fromNullishOr(
    members.find((service) => on[service.id] !== undefined) ?? members[0]
  ).pipe(Option.map((service) => atSite(service, record.site, record.region)));
};

/** A registered service that is turned on for the account, to ask its suite who it is. */
export const serviceFor = Effect.fnUntraced(function* serviceFor(
  record: AccountRecord
) {
  return pickService(yield* membersOf(record.service), record);
});

/** Both account stores use the same order in a listing. */
export const accountOrder = (
  a: Pick<Account, "service" | "account">,
  b: Pick<Account, "service" | "account">
) => keyOf(a.service, a.account).localeCompare(keyOf(b.service, b.account));

/** Every account, or none when one of them does not read: an account that is missing may be there. */
export const everyAccount = accounts.whole;

/**
 * Every account of one suite, or none when one that may be of it does not read. One that says it is
 * another suite's hides nothing of this one, so a broken record of one service holds up no other.
 */
export const everyAccountOf = (suite: string) =>
  accounts
    .wholeBut(
      Schema.Struct({
        service: Schema.NonEmptyString.check(
          Schema.makeFilter((service) => service !== suite)
        ),
      })
    )
    .pipe(
      Effect.map(
        Option.map((all) => all.filter(({ service }) => service === suite))
      )
    );

/** The accounts of one suite, or of all. */
export const accountsOf = Effect.fnUntraced(function* accountsOf(
  service?: string
) {
  const all = yield* accounts.list;
  return all
    .filter((record) => service === undefined || record.service === service)
    .toSorted(accountOrder);
});

/** Every account that signed in through a suite's OAuth apps, those of suites kept apart too. */
export const accountsOfApp = Effect.fnUntraced(function* accountsOfApp(
  suite: string
) {
  return (yield* accountsOf()).filter(
    (record) => appSuite(record.service) === appSuite(suite)
  );
});

/** Whether a name is another person's in any suite of the app: what their account is stored under or shown by. */
export const someoneElses = Effect.fnUntraced(function* someoneElses(
  suite: string,
  person: string,
  name: string
) {
  return (yield* accountsOfApp(suite)).some(
    ({ account, identity, title }) =>
      (account === name || title === name) && identity.id !== person
  );
});

/**
 * What a person's account is called in a suite: what it is called there already, else the name asked
 * for. In the suites of one app a name is one person's: whoever names an account in Google and then
 * in Google Cloud means the same one. So a name that is someone else's in any of them, or that a new
 * account of the suite cannot have, becomes a free one, or the one the person goes by in another of
 * them.
 */
export const nameFor = Effect.fnUntraced(function* nameFor(
  suite: string,
  person: string,
  name: string
) {
  const all = yield* accountsOfApp(suite);
  const theirs = all.filter(({ identity }) => identity.id === person);
  const here = theirs.find(({ service }) => service === suite);
  if (here !== undefined) {
    return here.account;
  }
  const others = new Set(yield* namesTaken(suite));
  for (const { account, identity, title } of all) {
    if (identity.id !== person) {
      others.add(account).add(title ?? account);
    }
  }
  if (!others.has(name)) {
    return name;
  }
  const known = theirs.find(({ account }) => !others.has(account));
  if (known !== undefined) {
    return known.account;
  }
  // A name connect gave by itself stays one: the page shows who the account is instead of it.
  if (isOwnLabel(name)) {
    return freeName([...others]);
  }
  let free = name;
  for (let n = 2; others.has(free); n += 1) {
    free = `${name.slice(0, 28)}-${n}`;
  }
  return free;
});

/**
 * The account calls use when they name none: the one that was chosen, else the only one there
 * is. With several accounts and none chosen there is no default, and nothing is guessed.
 */
export const defaultFrom = <A extends { readonly account: string }>(
  chosen: Option.Option<string>,
  records: readonly A[]
): Option.Option<A> => {
  const named = chosen.pipe(
    Option.flatMap((name) =>
      Option.fromNullishOr(records.find((record) => record.account === name))
    )
  );
  const [only] = records;
  return Option.isNone(named) && records.length === 1
    ? Option.fromNullishOr(only)
    : named;
};

/** One choice per label, even when both stores keep the same account name. */
export const accountChoices = (
  ordinary: readonly Pick<Account, "account">[],
  steps: readonly Pick<Account, "account">[]
) => [
  ...new Map([...ordinary, ...steps].map((row) => [row.account, row])).values(),
];

export const chosenDefault = (service: string) =>
  defaults
    .get(service)
    .pipe(
      Effect.map((saved) => saved.pipe(Option.map(({ account }) => account)))
    );

/** Who an account is: at another site the same id is someone else. */
export interface Person {
  readonly identity: { readonly id: string };
  readonly site?: string | undefined;
}

export const samePerson = (a: Person, b: Person) =>
  a.identity.id === b.identity.id && a.site === b.site;

/**
 * The services on among accounts, each on the account of its own suite: one turned on before it was
 * kept apart is on no more, though the old account still lists it. One whose worker is stopped is
 * on: nobody turned it off.
 */
export const onAmong = (
  records: readonly AccountRecord[],
  registered: readonly Service[]
): readonly string[] => {
  const suites = new Map(
    registered.map((member) => [member.id, suiteOf(member)])
  );
  return records.flatMap((record) =>
    Object.keys(onOf(record)).filter(
      (id) => (suites.get(id) ?? record.service) === record.service
    )
  );
};

/** A service's accounts and which of them is the default, read together with every other account. */
const accountsAndDefault = Effect.fnUntraced(function* accountsAndDefault(
  service: string
) {
  const [chosen, all] = yield* Effect.all(
    [chosenDefault(service), accountsOf()],
    { concurrency: "unbounded" }
  );
  const records = all.filter((record) => record.service === service);
  return { all, fallback: defaultFrom(chosen, records), records };
});

export const defaultOf = Effect.fnUntraced(function* defaultOf(
  service: string
) {
  const { fallback } = yield* accountsAndDefault(service);
  return fallback.pipe(Option.map((record) => record.account));
});

/** The suite and the name a key was made of (keyOf); no suite's id holds a colon. */
const parts = (key: string) => {
  const at = key.indexOf(":");
  return [key.slice(0, at), key.slice(at + 1)] as const;
};

/** Says once that whose a name was first cannot be read, which keeps new accounts off it. */
const sayNote = (service: string, name: string, readable: boolean) =>
  sayOnChange(
    `Storing a new ${service} account as ${name}`,
    readable
      ? undefined
      : "whose that name was first is unreadable, so none is; one nobody named gets the next free name"
  );

/**
 * Whether what is stored under a name is no account that reads, which no new one can replace and
 * which connect says once. A read that failed says nothing of it.
 */
const isDamaged = Effect.fnUntraced(function* isDamaged(
  service: string,
  name: string
) {
  const held = yield* accounts.read(keyOf(service, name));
  if (held._tag === "unreadable" && !held.damaged) {
    return false;
  }
  const damaged = held._tag === "unreadable";
  yield* sayOnChange(
    `Reading the ${service} account ${name}`,
    damaged
      ? "what is stored of it does not read, so it is in no list and no call finds it; a new account gets another name"
      : undefined
  );
  return damaged;
});

/**
 * The names a new account cannot have, by suite: every stored name, and every title now and before.
 * Read off the keys, so one whose record or note does not read is among them.
 */
export const accountsAndNames = Effect.gen(function* accountsAndNames() {
  const [stored, noted] = yield* Effect.all([accounts.keys, firstGiven.keys], {
    concurrency: "unbounded",
  });
  // After their keys, so a note written meanwhile is not taken for one that does not read.
  const [records, notes] = yield* Effect.all([accounts.list, firstGiven.list], {
    concurrency: "unbounded",
  });
  const byKey = new Map(
    notes.map((first) => [keyOf(first.service, first.name), first])
  );
  const taken = new Map<string, string[]>();
  const take = (service: string, name: string) => {
    taken.set(service, [...(taken.get(service) ?? []), name]);
  };
  const readable = new Set(
    records.map(({ account, service }) => keyOf(service, account))
  );
  for (const key of stored) {
    take(...parts(key));
    if (!readable.has(key)) {
      yield* isDamaged(...parts(key));
    }
  }
  for (const { service, title } of records) {
    if (title !== undefined) {
      take(service, title);
    }
  }
  for (const key of noted) {
    const first = byKey.get(key);
    if (first === undefined) {
      yield* sayNote(...parts(key), false);
    }
    if (first?.stored !== true) {
      take(...parts(key));
    }
  }
  return { records, taken };
});

export const takenNames = accountsAndNames.pipe(
  Effect.map(({ taken }) => taken)
);

/** The names of one suite a new account cannot have. */
export const namesTaken = (service: string) =>
  takenNames.pipe(Effect.map((taken) => taken.get(service) ?? []));

/** What an account nobody named is stored under: main, whether it is there or not, else the next free name. */
const ownName = Effect.fnUntraced(function* ownName(service: string) {
  const main = yield* accounts.get(keyOf(service, "main"));
  return Option.isSome(main) ? "main" : freeName(yield* namesTaken(service));
});

/**
 * The stored name an operator's declaration or a delivery means: the one it gives, as it is, else
 * the default account's, or the one an account nobody named gets. What it hands over never follows
 * a title.
 */
export const followedAccount = Effect.fnUntraced(function* followedAccount(
  service: string,
  account: string | undefined
) {
  return (
    account ??
    Option.getOrUndefined(yield* defaultOf(service)) ??
    (yield* ownName(service))
  );
});

/**
 * Notes that a title is this account's, unless it was another's first. One kept from an account
 * stored under that name, removed since, is a title's from now on: a call may name it while it is
 * shown, so no new account may be stored under it either.
 */
export const giveTitle = (
  record: { readonly account_id: string; readonly service: string },
  title: string
) =>
  firstGiven
    .create(keyOf(record.service, title), {
      account_id: record.account_id,
      name: title,
      service: record.service,
    })
    .pipe(
      Effect.flatMap((created) =>
        created
          ? Effect.void
          : firstGiven
              .modify(keyOf(record.service, title), (first) =>
                first.stored === true
                  ? Option.some(Struct.omit(first, ["stored"]))
                  : Option.none()
              )
              .pipe(Effect.asVoid)
      )
    );

/**
 * Notes that a title an account lets go of leads to nobody, unless whose it was first is noted: with
 * that note lost, or never written, nothing says it was this account's.
 */
export const leaveTitle = (service: string, title: string) =>
  giveTitle({ account_id: "", service }, title);

/**
 * Whether an account's title leads calls to it: only while the note of whose it was first names
 * this account. With no note, or one that does not read, the title may have been someone else's in
 * a call still waiting, so it leads nowhere and connect says so once. A website account's title
 * from before the notes has none either: no call was ever led by one, so nothing is lost by it, and
 * the next name it is given has its note.
 */
const titleLeads = Effect.fnUntraced(function* titleLeads(
  record: AccountRecord,
  title: string
) {
  const { account, service } = record;
  const first = yield* firstGiven.read(keyOf(service, title));
  if (first._tag === "present") {
    return first.value.account_id === record.account_id;
  }
  yield* sayOnChange(
    `Calling the ${service} account ${account} by its title`,
    `whose that name was first is ${first._tag === "absent" ? "not noted" : "unreadable"}; calls use ${account}, or a new name given with Rename`
  );
  return false;
});

/**
 * The account a name was the title of before it was renamed, while no other shows that name. Only
 * the account the note names, which had it first, so it never leads to somebody else's.
 */
const calledBefore = Effect.fnUntraced(function* calledBefore(
  service: string,
  name: string
) {
  const first = yield* firstGiven.read(keyOf(service, name));
  if (first._tag !== "present" || first.value.stored === true) {
    return Option.none<AccountRecord>();
  }
  const { account_id: id } = first.value;
  return Option.fromNullishOr(
    (yield* accountsOf(service)).find(
      (record) => record.account_id !== undefined && record.account_id === id
    )
  );
});

/**
 * The account a name given in a call leads to: the one stored under it, else the one account of the
 * suite whose title it is. `member` as readied takes it.
 */
export const namedAccount = Effect.fnUntraced(function* namedAccount(
  service: string,
  name: string,
  member?: Service
) {
  const stored = yield* accounts.get(keyOf(service, name));
  if (Option.isSome(stored)) {
    return Option.some(yield* readied(stored.value, member));
  }
  const titled = (yield* accountsOf(service)).filter(
    ({ title }) => title === name
  );
  const [only] = titled;
  if (only === undefined || titled.length !== 1) {
    return Option.none<AccountRecord>();
  }
  const record = yield* readied(only, member);
  return (yield* titleLeads(record, name))
    ? Option.some(record)
    : Option.none<AccountRecord>();
});

/**
 * The account a call that uses one means: as namedAccount, else the one whose title the name was, so
 * that what was set up with it, such as a schedule, goes on working. Never for a sign-in, a link or
 * an import: whoever gives an old name there may mean a new account.
 */
export const usedAccount = Effect.fnUntraced(function* usedAccount(
  service: string,
  name: string,
  member?: Service
) {
  const found = yield* namedAccount(service, name, member);
  if (Option.isSome(found)) {
    return found;
  }
  const shown = (yield* accountsOf(service)).some(
    ({ title }) => title === name
  );
  const before = shown
    ? Option.none<AccountRecord>()
    : yield* calledBefore(service, name);
  return Option.isSome(before)
    ? Option.some(yield* readied(before.value, member))
    : before;
});

/**
 * Whether no new account may be stored under a name: another shows it as its title, or was the
 * first to, so a call that names it could mean either.
 */
export const isTitle = Effect.fnUntraced(function* isTitle(
  service: string,
  name: string
) {
  const [records, first] = yield* Effect.all(
    [accountsOf(service), firstGiven.read(keyOf(service, name))],
    { concurrency: "unbounded" }
  );
  yield* sayNote(service, name, first._tag !== "unreadable");
  return (
    records.some(({ title }) => title === name) ||
    first._tag === "unreadable" ||
    (first._tag === "present" && first.value.stored !== true)
  );
});

/**
 * The stored name of the account a sign-in, a link or an import means: the account the name given
 * leads to, a new one of that name, or, with none given, the default account's or a first one. A name
 * that is or was another account's title is refused, so no second account is made beside it.
 */
export const accountFor = Effect.fnUntraced(function* accountFor(
  service: string,
  account: string | undefined
) {
  if (account === undefined) {
    return yield* followedAccount(service, undefined);
  }
  const found = yield* namedAccount(service, account);
  if (Option.isSome(found)) {
    return found.value.account;
  }
  return (yield* isTitle(service, account))
    ? yield* signInFailed("not_set_up", say("accounts.name-given"))
    : account;
});

export const setDefault = (service: string, account: string) =>
  defaults.set(service, { account, service });

/** Keep the sign-in link pointed at the member that needs the account. */
export const missingAccount = Effect.fnUntraced(function* missingAccount(
  service: string,
  account: string | undefined,
  via: string,
  available: readonly string[]
) {
  const firstName =
    account === undefined && available.length === 0
      ? yield* ownName(service)
      : undefined;
  // Where a sign-in under the name could keep nothing, the link says none.
  const isUsable =
    account !== undefined &&
    !(yield* isTitle(service, account)) &&
    !(yield* isDamaged(service, account));
  const emails = Object.fromEntries(
    (yield* accountsOf(service)).flatMap((record) => {
      const email =
        record.identity_hashed === true ? undefined : emailOf(record);
      return email === undefined
        ? []
        : [record.account, record.title].flatMap((name) =>
            name !== undefined && available.includes(name)
              ? [[name, email] as const]
              : []
          );
    })
  );
  const known = Object.keys(emails).length === 0 ? undefined : { emails };
  return yield* new AccountNotFound({
    ...(account === undefined ? {} : { account }),
    available,
    ...known,
    service,
    // With nothing connected yet, one click connects the first account, as main. A name no new
    // account can have is left out, and the page picks a free one.
    sign_in_url: signInUrl(
      yield* publicUrl,
      via,
      isUsable ? account : firstName
    ),
  });
});

/**
 * One name per account for a call to use: the title its person knows it by where that leads to it,
 * else the stored one. A website's worker asks web-sessions, which knows only the stored name.
 */
export const callNames = Effect.fnUntraced(function* callNames(
  service: string,
  records: readonly AccountRecord[]
) {
  const web = (yield* membersOf(service)).some(
    ({ auth }) => auth.type === "web_session"
  );
  const names: string[] = [];
  for (const record of records) {
    const { account, title } = record;
    const leads =
      !web && title !== undefined && (yield* titleLeads(record, title));
    names.push(leads ? title : account);
  }
  return names;
});

/**
 * The account stored under exactly this name, for a caller that holds a stored name (a delivery, a
 * keeper, a record read before): never one the name leads to as a title.
 */
export const accountAt = Effect.fnUntraced(function* accountAt(
  service: string,
  account: string,
  via: string = service
) {
  const found = yield* accounts.get(keyOf(service, account));
  return Option.isSome(found)
    ? yield* readied(found.value)
    : yield* missingAccount(
        service,
        account,
        via,
        yield* callNames(service, yield* accountsOf(service))
      );
});

/**
 * The account of a suite a call means: the one its name leads to (usedAccount), else the suite's
 * default. `via` is the service the call was for, which the sign-in link in a failure turns on, and
 * `member` its description, for a caller that has just read it (readied).
 */
export const findAccount = Effect.fnUntraced(function* findAccount(
  service: string,
  account: string | undefined,
  via: string = service,
  member?: Service
) {
  // The common cases are one read: the account named, or the default that was chosen.
  const wanted =
    account ?? Option.getOrUndefined(yield* chosenDefault(service));
  if (wanted !== undefined) {
    const found = yield* account === undefined
      ? accounts.get(keyOf(service, wanted))
      : usedAccount(service, wanted, member);
    if (Option.isSome(found)) {
      return yield* readied(found.value, member);
    }
  }
  const { fallback, records } = yield* accountsAndDefault(service);
  if (account === undefined && Option.isSome(fallback)) {
    return yield* readied(fallback.value, member);
  }
  return yield* missingAccount(
    service,
    account,
    via,
    yield* callNames(service, records)
  );
});

/**
 * The suite's one account with this id, or none: never the default, and never one from before ids,
 * which nothing can tell apart by id.
 */
export const findAccountById = Effect.fnUntraced(function* findAccountById(
  service: string,
  accountId: string
) {
  const found = (yield* accountsOf(service)).filter(
    (record) => record.account_id === accountId
  );
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    return Option.none<AccountRecord>();
  }
  const record = yield* readied(only);
  return record.account_id === accountId
    ? Option.some(record)
    : Option.none<AccountRecord>();
});

/**
 * A record as it is written: with its account id, the one it carries, else the one stored before
 * it (a record rebuilt by a sign-in again), else a new one; and with the id of its status.
 */
const withIds = (
  record: AccountRecord,
  stored?: AccountRecord
): AccountRecord =>
  withStatusId(
    record.account_id === undefined
      ? { ...record, account_id: stored?.account_id ?? randomUUID() }
      : record,
    stored
  );

/** How many times a save goes from replacing to creating and back before it writes as it can. */
const SAVE_TRIES = 3;

/**
 * Store an account, keeping the account id of the record it replaces. The id is read in the same
 * compare-and-set that writes, so an id given meanwhile (a first read giving a record from before
 * ids its id, another save) is the one kept, never replaced by a new one. For tests alone: it does not
 * ask whether the name is another account's title, which `createAccount` and `saveSignIn` do.
 */
export const saveAccount = Effect.fnUntraced(function* saveAccount(
  record: AccountRecord
) {
  const key = keyOf(record.service, record.account);
  for (let attempt = 0; attempt < SAVE_TRIES; attempt += 1) {
    const replaced = yield* accounts.modify(key, (stored) =>
      Option.some(withIds(record, stored))
    );
    if (Option.isSome(replaced)) {
      return;
    }
    const held = yield* accounts.read(key);
    if (held._tag === "absent") {
      // Nothing there: created only if nothing came meanwhile, else replaced on the next try.
      if (yield* accounts.create(key, withIds(record))) {
        return;
      }
    } else if (
      held._tag === "unreadable" &&
      // Asked again, so a failed read fails the save rather than passing for a bad record.
      Option.isNone(yield* accounts.get(key))
    ) {
      // What is stored does not decode, so it holds no id to keep: replaced, as before ids.
      yield* accounts.set(key, withIds(record));
      return;
    }
  }
  // Every try lost to another write: written with the id stored now, as a save always was.
  yield* Effect.logWarning(
    `connect.accounts ${key}: saved without compare-and-set after ${SAVE_TRIES} tries`
  );
  const latest = yield* accounts.get(key);
  yield* accounts.set(key, withIds(record, Option.getOrUndefined(latest)));
});

/** Whether the account stored now is the one a sign-in read: its id, or for a record from before ids its connected_at. */
export const sameAccount = (stored: AccountRecord, checked: AccountRecord) =>
  checked.account_id === undefined
    ? stored.connected_at === checked.connected_at
    : stored.account_id === checked.account_id;

/**
 * Whether the account stored now is still the one a renewal was checked against: the same
 * account (its id, or for a record from before ids its connected_at), with every service the
 * renewal writes still on.
 */
const stillRenewing = (
  stored: AccountRecord,
  checked: AccountRecord,
  record: AccountRecord,
  renewed: Renewed
): boolean =>
  sameAccount(stored, checked) &&
  !renewalWidens(stored, Object.keys(onOf(record))) &&
  // Nothing on that it did not renew: its grant replaces the account's, and would not reach a
  // service another sign-in turned on meanwhile.
  Object.keys(onOf(stored)).every((id) => renewed.services.includes(id)) &&
  // An Amazon device account keeps at least one of its stores (renewalInto).
  !noStoreLeft(stored.sites, record.sites);

/**
 * The stores an Amazon device account keeps through a renewal: those it was connected for that
 * its description still lists. A renewal never adds one; a description that lists none of them
 * is no renewal of the account, which signs in afresh instead.
 */
const keptSites = (
  stored: readonly string[] | undefined,
  offered: readonly string[] | undefined
) =>
  (stored ?? []).filter(
    (site) => offered === undefined || offered.includes(site)
  );

/**
 * Whether an Amazon device account has none of its stores left in what its description offers
 * now: a renewal cannot keep any, and the account is connected afresh instead.
 */
export const noStoreLeft = (
  stored: readonly string[] | undefined,
  offered: readonly string[] | undefined
) => stored !== undefined && keptSites(stored, offered).length === 0;

/**
 * The fields of an account a renewal brings, where it has them (renewalInto). The page's mark is
 * among them: a renewal begun anywhere but connect's page leaves the account without it.
 */
const RENEWAL_OWNS = [
  "began_at",
  "begun_on_page",
  "checked_at",
  "client_id",
  "client_ref",
  "expires_at",
  "grant_generation",
  "identity_hashed",
  "identity_origin",
  "refresh_ends_at",
  "refresh_rolls",
  "proved_at",
  "renewed_at",
  "signed_in_at",
] as const;

/** What a renewal renewed: the services it asked for again, and any it turns off. */
export interface Renewed {
  readonly services: readonly string[];
  /** Those the provider was asked for: one of them still off was withheld. */
  readonly asked?: readonly string[];
}

/**
 * A renewal's record merged into the account as stored now: the renewal brings only what it owns,
 * its grant's write, client, expiry, the times it checked and renewed, the identity it was told
 * and how it is bound, the account working again, and, of the services it renewed, which stay on
 * (one whose scopes were withheld goes off) at which address, with their scopes. Everything else is
 * the account's as it is now: a service turned on since, a label, a name given, its site.
 */
export const renewalInto = (
  stored: AccountRecord,
  record: AccountRecord,
  renewed: Renewed
): AccountRecord => {
  const {
    api_states: _states,
    began_at: _began,
    begun_on_page: _mark,
    checked_at: _checked,
    check_retry: _retry,
    client_id: _client,
    client_ref: _clientRef,
    expires_at: _expires,
    first_no: _firstNo,
    from_vault: _fromVault,
    overruled_at: _overruled,
    paid_checks: _paid,
    grant_generation: _generation,
    identity_hashed: _hashed,
    identity_origin: _origin,
    last_error: _lastError,
    left_out: _leftOut,
    left_out_marks: _marks,
    proved_at: _proved,
    reason: _reason,
    refresh_ends_at: _refreshEnds,
    refresh_rolls: _refreshRolls,
    renewal_refused_at: _renewalRefusedAt,
    renewed_at: _renewed,
    signed_in_at: _signedIn,
    not_for_account: _notFor,
    used_at: _used,
    withheld: _withheld,
    ...kept
  } = stored;
  // What it renewed is everything the account has on (stillRenewing): on, at the address it was
  // renewed for, is what its grant was granted; a service withheld, or no longer registered, goes
  // off. Its scopes are the grant's.
  const renewedOn = onOf(record);
  const on = Object.fromEntries(
    renewed.services.flatMap((id) => {
      const origin = renewedOn[id];
      return origin === undefined ? [] : [[id, origin] as const];
    })
  );
  const { scopes } = record;
  const merged: Types.Mutable<AccountRecord> = {
    ...kept,
    ...Struct.pick(record, RENEWAL_OWNS),
    // Reconnect asks nobody what to leave out: what was left out stays so.
    ...keptChoice(stored, { asked: renewed.asked ?? [], on: Object.keys(on) }),
    identity: record.identity,
    on,
    scopes,
    status: "connected",
  };
  if (stored.sites !== undefined) {
    merged.sites = keptSites(stored.sites, record.sites);
  }
  // An Identity Center renewal brings the region it signed in at: a regional portal's host names
  // it, and the account's later renewals and portal requests go there.
  if (record.region !== undefined) {
    merged.region = record.region;
  }
  return merged;
};

/**
 * A renewal's record, written by compare-and-set only while the account is still the one it was
 * checked against (stillRenewing): whether it was written. One that lost to the account removed,
 * made again, or with a service turned off meanwhile writes nothing, so a renewal never creates
 * an account or puts back what was taken off.
 */
export const saveRenewal = (
  record: AccountRecord,
  checked: AccountRecord,
  renewed: Renewed
) =>
  modifyAccount(record, (stored) =>
    stillRenewing(stored, checked, record, renewed)
      ? Option.some(renewalInto(stored, record, renewed))
      : Option.none()
  ).pipe(Effect.map(Option.isSome));

/**
 * A new account's record with its ids, made before it is written, so the record a caller keeps is
 * the one stored (and compares equal to it).
 */
export const withNewAccountId = (
  record: AccountRecord
): AccountRecord & { readonly account_id: string } => ({
  ...record,
  account_id: record.account_id ?? randomUUID(),
  status_id: randomUUID(),
});

/**
 * Store a new account only if none is stored under its name yet and the name is no other account's
 * title: whether it was stored.
 */
export const createAccount = (
  record: AccountRecord & { readonly account_id: string }
) =>
  isTitle(record.service, record.account).pipe(
    Effect.flatMap((held) =>
      held
        ? Effect.succeed(false)
        : accounts.create(
            keyOf(record.service, record.account),
            withIds(record)
          )
    ),
    whileNaming(record.service)
  );

const GIVEN_FIELDS = [
  "from_email",
  "inputs",
  "inputs_ahead",
  "inputs_asked",
  "title",
] as const;

/**
 * A record made anew for an account already there (signed in again for more services, its key
 * replaced, its sign-in recovered), with the inputs and the title the account has as it is stored
 * now: none of these says anything of them, and one may have been given meanwhile.
 */
export const keepingGiven = (
  record: AccountRecord,
  stored: Partial<Pick<AccountRecord, (typeof GIVEN_FIELDS)[number]>>
): AccountRecord => ({
  ...Struct.omit(record, GIVEN_FIELDS),
  ...Struct.pick(stored, GIVEN_FIELDS),
});

/**
 * A sign-in's record that is no renewal (one that may make the account or turn more on), written
 * by compare-and-set against what it read: made only while there is still none, replaced only while
 * it is the same account. Whether it was written: a sign-in whose account was removed, made again or
 * made by another sign-in meanwhile writes nothing, so it never makes an account again under an id
 * it read before the account went.
 */
export const saveSignIn = Effect.fnUntraced(function* saveSignIn(
  record: AccountRecord & { readonly account_id: string },
  checked: AccountRecord | undefined
) {
  if (checked === undefined) {
    return yield* createAccount(record);
  }
  const written = yield* accounts.modify(
    keyOf(record.service, record.account),
    (stored) =>
      sameAccount(stored, checked)
        ? Option.some(withIds(keepingGiven(record, stored), stored))
        : Option.none()
  );
  return Option.isSome(written);
});

/** The stored record of an account, which may have changed or gone since a copy was read. */
export const storedAccount = (record: {
  readonly service: string;
  readonly account: string;
}) => accounts.get(keyOf(record.service, record.account));

/** Only an absent account leaves its name free for session cleanup. */
export const readStoredAccount = (service: string, account: string) =>
  accounts.read(keyOf(service, account));

/** Removes an account only while it is still one `still` accepts: whether it was removed. */
export const takeAccountIf = (
  record: { readonly service: string; readonly account: string },
  still: (stored: AccountRecord) => boolean
) => accounts.takeIf(keyOf(record.service, record.account), still);

/**
 * Changes a stored account by compare-and-set, asking `change` again on a fresh read when another
 * write came first: the record replaced and the new one, if written.
 */
export const modifyAccount = (
  record: { readonly service: string; readonly account: string },
  change: (stored: AccountRecord) => Option.Option<AccountRecord>
) =>
  accounts.modify(keyOf(record.service, record.account), (stored) =>
    Option.map(change(stored), (next) => withIds(next, stored))
  );

/** Accounts already warned of this process: a record that cannot be rewritten says so once. */
const keptWarned = new Set<string>();

/**
 * The customer an Amazon device account's grant keeps, read back from the token store itself
 * before its record is rewritten (amazon-identity.ts), or none when the record has nothing to
 * move out or is no Amazon device account's. A record that holds the opaque id already, marked,
 * is no candidate at all: its name is never read for an answer (shownIdentity), so it needs no
 * rewrite. Whether a record is an Amazon device one is told by the sign-in its suite has
 * registered now, alone; with nothing of its suite registered, by the record's own `client_id`
 * naming the device its grant keeps (namesDevice). A grant's device alone never makes one: a
 * record beside it may be anyone's. A grant that the store does not hold, that keeps no whole
 * device or no client id of it, that keeps another customer, or that cannot be read leaves the
 * record as it is, with a warning that names the account and no id, once per account while this
 * process runs; the next read tries again.
 */
const customerToHash = Effect.fnUntraced(function* customerToHash(
  record: AccountRecord,
  members: readonly Service[]
) {
  if (!awaitsHashing(record)) {
    return Option.none<Customer>();
  }
  const registered = members.length > 0;
  if (
    registered
      ? !members.some((service) => service.auth.type === "amazon_device")
      : record.client_id === undefined
  ) {
    return Option.none<Customer>();
  }
  const read = yield* (yield* DeviceGrants)
    .durable(record.service, record.account)
    .pipe(Effect.result);
  if (
    !registered &&
    !(
      Result.isSuccess(read) &&
      Option.isSome(read.success) &&
      namesDevice(record.client_id, read.success.value)
    )
  ) {
    return Option.none<Customer>();
  }
  const found = Result.isSuccess(read)
    ? read.success.pipe(Option.map(customerOf))
    : Option.none();
  if (
    Option.isSome(found) &&
    "customer" in found.value &&
    Option.isSome(hashedRecord(record, found.value.customer))
  ) {
    return Option.some(found.value.customer);
  }
  const key = keyOf(record.service, record.account);
  if (!keptWarned.has(key)) {
    keptWarned.add(key);
    let why = "holds another customer";
    if (Result.isFailure(read)) {
      why = "could not be read";
    } else if (Option.isNone(found)) {
      why = "is not there";
    } else if ("missing" in found.value) {
      why =
        found.value.missing === "no_device"
          ? "holds no device"
          : "holds no client id of its device";
    }
    yield* Effect.logWarning(
      `connect.accounts ${key}: kept with its customer id, since its sign-in in the token store ${why}`
    );
  }
  return Option.none<Customer>();
});

/**
 * Whether a record's stored name is an Amazon device account's, which holds only the name the
 * person gave it (amazonName): one whose suite is registered with an Amazon device sign-in, or one
 * marked `identity_hashed`, which only such a sign-in writes. A marked record of a suite with
 * nothing registered and nothing of Amazon's on it (no stores, no `client_id`) is left alone:
 * nothing but the mark, which any worker on the engine may have written, says it is one.
 */
const keepsAmazonName = (
  record: AccountRecord,
  members: readonly Service[]
): boolean =>
  members.some((service) => service.auth.type === "amazon_device") ||
  (record.identity_hashed === true &&
    (members.length > 0 ||
      record.sites !== undefined ||
      record.client_id !== undefined));

/**
 * What a stored record becomes when it is read for use: an Amazon one with the customer id and the
 * device moved out, when `customer` was read back from its grant; an Amazon one's name set to the
 * one the person gave it when it holds any other (a name of Amazon's an earlier connect kept, one
 * left from before a rename), so nothing of Amazon's stays in `state`; and one from before ids with
 * its account id (modifyAccount gives it). None when there is nothing to write.
 */
const readiedChange = (
  current: AccountRecord,
  customer: Option.Option<Customer>,
  members: readonly Service[]
): Option.Option<AccountRecord> => {
  const hashed =
    Option.isSome(customer) && awaitsHashing(current)
      ? hashedRecord(current, customer.value)
      : Option.none();
  if (Option.isSome(hashed)) {
    return hashed;
  }
  const name = amazonName(current);
  if (keepsAmazonName(current, members) && current.identity.name !== name) {
    return Option.some({
      ...current,
      identity: { ...current.identity, name },
    });
  }
  return current.account_id === undefined
    ? Option.some(current)
    : Option.none();
};

/**
 * A record read for use, written back the first time it is read, in one compare-and-set: an Amazon
 * one's customer id and device moved out once its grant is read back and holds them, its name set
 * to the person's (no grant read is needed for that), and one from before ids given its account
 * id. Whoever writes first wins; the record read back is the one kept.
 *
 * Whether it is an Amazon one is asked of its suite's services. A `member` of that suite the caller
 * has just read answers for them all, since a suite has one sign-in (whyNotInSuite in services.ts);
 * without one every registered service is listed.
 */
const readied = Effect.fnUntraced(function* readied(
  record: AccountRecord,
  member?: Service
) {
  const members =
    member === undefined ? yield* membersOf(record.service) : [member];
  const customer = yield* customerToHash(record, members);
  if (Option.isNone(readiedChange(record, customer, members))) {
    return record;
  }
  const written = yield* modifyAccount(record, (current) =>
    readiedChange(current, customer, members)
  );
  if (Option.isSome(written)) {
    return written.value.after;
  }
  // Another write did it first, or the account went meanwhile.
  return Option.getOrElse(yield* storedAccount(record), () => record);
});

/**
 * The account id a sign-in's grant and record carry: a new account's, or the account's own. One
 * from before ids is given its id first, by compare-and-set, so an id another read gave it
 * meanwhile is the one kept.
 */
export const accountIdOf = Effect.fnUntraced(function* accountIdOf(
  existing: AccountRecord | undefined
) {
  if (existing === undefined) {
    return randomUUID();
  }
  if (existing.account_id !== undefined) {
    return existing.account_id;
  }
  // Only while it is still the account the sign-in read: another under the name since has an id
  // of its own, which is never this sign-in's.
  const given = yield* modifyAccount(existing, (current) =>
    sameAccount(current, existing) ? Option.some(current) : Option.none()
  );
  return Option.match(given, {
    onNone: () => randomUUID(),
    onSome: ({ after }) => after.account_id ?? randomUUID(),
  });
});

/** As updateAccount, with the record before and after when that changed it. */
export const changeAccount = (
  record: AccountRecord,
  change: (current: AccountRecord) => AccountRecord
) =>
  modifyAccount(record, (current) => {
    const next = change(current);
    return JSON.stringify(next) === JSON.stringify(current)
      ? Option.none()
      : Option.some(next);
  });

/**
 * Change the stored record, starting from what is stored now rather than from a copy read
 * earlier, by compare-and-set, so a write meanwhile is not lost. An account that was removed in
 * the meantime stays removed.
 */
export const updateAccount = (
  record: AccountRecord,
  change: (current: AccountRecord) => AccountRecord
) => changeAccount(record, change).pipe(Effect.asVoid);

/** A suite's accounts, the one connected first at the front. */
const oldestFirst = (service: string) =>
  accountsOf(service).pipe(
    Effect.map((records) =>
      records.toSorted((a, b) => a.connected_at.localeCompare(b.connected_at))
    )
  );

/**
 * Stores a default for a suite that has none, or whose default is gone, so that adding another
 * account changes nothing of which one its copies follow: `prefer`, when it is one of its
 * accounts, else the oldest.
 */
export const settleDefault = Effect.fnUntraced(function* settleDefault(
  service: string,
  prefer?: string
) {
  const chosen = yield* chosenDefault(service);
  const records = yield* oldestFirst(service);
  const next = records.find(({ account }) => account === prefer) ?? records[0];
  if (
    next === undefined ||
    records.some(({ account }) => Option.contains(chosen, account))
  ) {
    return;
  }
  if (Option.isNone(chosen)) {
    yield* defaults.create(service, { account: next.account, service });
    return;
  }
  // Only over the default that was read: another the person chose meanwhile stays.
  yield* defaults.modify(service, (stored) =>
    stored.account === chosen.value
      ? Option.some({ ...stored, account: next.account })
      : Option.none()
  );
});

/** Only suites with a copy that follows the default promote another account. */
export const deleteAccount = Effect.fnUntraced(function* deleteAccount(
  record: AccountRecord,
  promoteOldest?: boolean
) {
  const key = keyOf(record.service, record.account);
  // First, so another account called this from now on is not the one an older call named.
  yield* firstGiven.create(key, {
    account_id: record.account_id ?? "",
    name: record.account,
    service: record.service,
    stored: true,
  });
  if (record.title !== undefined) {
    yield* leaveTitle(record.service, record.title);
  }
  yield* accounts.remove(key);
  const [oldest] =
    promoteOldest === true ? yield* oldestFirst(record.service) : [];
  // Only while it is still the default: another the person chose meanwhile stays.
  const wasDefault = (chosen: { readonly account: string }) =>
    chosen.account === record.account;
  if (oldest === undefined) {
    yield* defaults.takeIf(record.service, wasDefault);
    return;
  }
  yield* defaults.modify(record.service, (chosen) =>
    wasDefault(chosen)
      ? Option.some({ ...chosen, account: oldest.account })
      : Option.none()
  );
});

/**
 * The id of an account whose key nobody can name: one per key, from a hash of where it is kept,
 * so the account says nothing of the reference and two such keys are two people.
 */
export const unnamedId = (secret: string) =>
  `key:${createHash("sha256").update(secret).digest("hex").slice(0, 16)}`;

const UNNAMED_ID = /^key:[0-9a-f]{16}$/u;

/**
 * Whether an account's identity is connect's own placeholder, not who the service says it is: an
 * unnamedId, or, from before those, the key's reference itself. Its name is the account's name at
 * the time, never the service's word for anyone.
 */
export const unnamedIdentity = (record: Pick<AccountRecord, "identity">) =>
  UNNAMED_ID.test(record.identity.id) ||
  record.identity.id.startsWith("secret://");

/** A key nobody has checked: its service says nobody's name, and no request with it went through yet. */
export const keyNeverWorked = (
  record: Pick<AccountRecord, "identity" | "key_worked_at">
) => unnamedIdentity(record) && record.key_worked_at === undefined;

/** Whether nothing ever showed that a key works: no request, and no check. */
export const neverShown = (
  record: Pick<AccountRecord, "identity" | "key_worked_at" | "proved_at">
) => keyNeverWorked(record) && record.proved_at === undefined;

/** A request may finish after the same secret reference was linked again. */
export const sameKey = (current: AccountRecord, checked: AccountRecord) =>
  current.secret === checked.secret &&
  current.key_revision === checked.key_revision;

/** How old the last proof of a key may be before a request that went through is written as a newer. */
const PROOF_NOTED_EVERY_MS = 24 * 3_600_000;

/**
 * Whether a request that just went through with this key says something its record does not: always
 * after a check that did not go through or a refusal that was noted, else once a day for each service.
 */
const saysMore = (service: Service, record: AccountRecord, at: string) => {
  const noted = record.used_at?.[service.id];
  return (
    keyNeverWorked(record) ||
    record.first_no !== undefined ||
    record.last_error !== undefined ||
    record.check_retry !== undefined ||
    noted === undefined ||
    Date.parse(at) - Date.parse(noted) >= PROOF_NOTED_EVERY_MS
  );
};

/**
 * The accounts a request's refusal was noted of in this process. A request sent before that carries
 * the account from before: this tells it that its success has something to take back, with no read
 * more for every other request.
 */
const refusedLately = new Set<string>();
const lately = ({ account, service }: AccountRecord) => keyOf(service, account);
export const noteRefusal = (record: AccountRecord) => {
  refusedLately.add(lately(record));
};
export const wasRefusedLately = (record: AccountRecord) =>
  refusedLately.has(lately(record));

/**
 * Whether its service said no to the account alone (a 403): it knows the key then, so a request that
 * works takes that back wherever it went. After a 401 it may not know the key at all.
 */
const onlyAccountRefused = (record: AccountRecord) =>
  isDoubted(record) &&
  record.first_no?.of !== "credential" &&
  record.first_no?.key_at === undefined;

/** What a record keeps of checks that did not go through: nothing, once one or a request did. */
export const MISSES = [
  "check_retry",
  "first_no",
  "last_error",
  "paid_checks",
] as const;

/**
 * The record without what a call that went through takes back. That its app's client secret is gone
 * stays said: the call was made with a token from before.
 */
export const withoutMisses = (record: AccountRecord): AccountRecord =>
  Struct.omit(
    record,
    worksWithoutSecret(record) ? ["first_no", "paid_checks"] : MISSES
  );

/**
 * The record with a real call to a service of its suite that went through now, a key's first one
 * included: nothing that service said before it stands.
 */
export const workedNow = (
  record: AccountRecord,
  service: Pick<Service, "id">,
  at: string
): AccountRecord => {
  const worked = {
    ...withoutMisses(record),
    proved_at: at,
    used_at: { ...record.used_at, [service.id]: at },
  };
  return keyNeverWorked(record) ? { ...worked, key_worked_at: at } : worked;
};

/**
 * Records that a request with an account's credential went through: from now on it works as far as
 * anyone can tell, whatever its service said before. Written at most once a day for each service
 * unless its last check failed, and only while the credential is still the one used. A write that
 * fails is said and leaves the request's answer as it is: the next request tries again.
 */
export const keyWorked = (
  service: Service,
  record: AccountRecord,
  /**
   * Whether it went where the key is looked at. Any other address may answer without looking, so
   * for a key nothing ever showed to work it neither shows that nor takes a 401 back.
   */
  looked = true
) =>
  now.pipe(
    Effect.flatMap((at) =>
      saysMore(service, record, at) || wasRefusedLately(record)
        ? noteWorked(service, record, at, looked)
        : Effect.void
    )
  );

/** A request went through where the last check was refused: that goes on for as long as both do. */
const overruledBy = (
  current: AccountRecord,
  at: string
): Pick<AccountRecord, "overruled_at"> =>
  isDoubted(current) || current.overruled_at !== undefined
    ? { overruled_at: at }
    : {};

const noteWorked = (
  service: Service,
  record: AccountRecord,
  at: string,
  looked: boolean
) =>
  Effect.gen(function* keyWorkedAt() {
    // Before the account is read: a refusal noted from here on is remembered anew.
    refusedLately.delete(lately(record));
    const changed = yield* modifyAccount(record, (current) =>
      current.status === "connected" &&
      sameKey(current, record) &&
      credentialOf(current) === credentialOf(record) &&
      (looked || !neverShown(current) || onlyAccountRefused(current)) &&
      saysMore(service, current, at)
        ? Option.some(
            // For a check that did not go through, it stands in: the next is a whole round away.
            current.last_error === undefined
              ? workedNow(current, service, at)
              : {
                  ...workedNow(current, service, at),
                  checked_at: at,
                  ...overruledBy(current, at),
                }
          )
        : Option.none()
    );
    if (Option.isNone(changed)) {
      return;
    }
    const { after, before } = changed.value;
    const unproved = provedAt(before, service) === undefined;
    if (unnamedIdentity(before) && unproved) {
      yield* announceConnected(suiteName(service), after, at);
    } else if (
      unproved ||
      before.last_error !== undefined ||
      before.check_retry !== undefined
    ) {
      // No account changed, but an open page still shows this one as it stood.
      yield* rereadPages;
    }
  }).pipe(
    Effect.tapCause(() =>
      Effect.logWarning(
        "a key's working request could not be recorded or announced"
      )
    ),
    Effect.ignore
  );

/**
 * Whether an account is an Amazon device one, whose identity id is Amazon's account number and
 * which never shows a name of Amazon's. Told by the suite's registered sign-in, or, with the
 * description gone, by the stores only such an account records. For what an answer shows, never
 * for what is written: showing a record as an Amazon one hides more, never less.
 */
const isVendorNumbered = (
  record: AccountRecord,
  registered: readonly Service[]
): boolean =>
  record.sites !== undefined ||
  registered.some(
    (service) =>
      suiteOf(service) === record.service &&
      service.auth.type === "amazon_device"
  );

/**
 * An identity as answers show it: one from before that held its key's reference, by its hash. An
 * Amazon device account (`amazonDevice`), and any record marked `identity_hashed`, which only an
 * Amazon device sign-in writes, shows the opaque id and the name the person gave the account, or
 * "Amazon account" (amazonName), worked out here every time: the stored name is never shown, so a
 * name Amazon gave, a label left from before a rename, or one a connect from before wrote back
 * never leaves connect. An id stored as the opaque id (marked, and 64 lowercase hex) is shown as it
 * is, never hashed twice; any other, marked or not, is shown hashed.
 */
export const shownIdentity = (
  record: Pick<
    AccountRecord,
    "account" | "identity" | "identity_hashed" | "named" | "title" | "user"
  >,
  amazonDevice: boolean
): Identity => {
  const { identity } = record;
  if (amazonDevice || record.identity_hashed === true) {
    return {
      id: holdsOpaque(record) ? identity.id : opaqueId(identity.id),
      name: amazonName(record),
    };
  }
  const email = emailOf(record);
  const who = identity.id.startsWith("secret://")
    ? {
        id: unnamedId(identity.id),
        name: identity.name.startsWith("secret://")
          ? unnamedId(identity.name)
          : identity.name,
      }
    : { id: identity.id, name: identity.name };
  return email === undefined ? who : { ...who, email };
};

/**
 * A record's stored reasons, said again from connect's table: never text it read back. One kept
 * before connect kept phrases is left out: connect cannot say what it was, and the account's status
 * already says whether it needs a person.
 */
const reasonsShown = (record: AccountRecord, status: Account["status"]) => {
  const reasons: Types.Mutable<
    Pick<
      Account,
      "check_ended" | "last_error" | "reason" | "check_pending" | "trouble"
    >
  > = {};
  const isReplacing =
    status === "connected" &&
    record.key_renewal !== undefined &&
    record.key_renewal.settled !== true;
  // Whatever a check or a request says meanwhile.
  const trouble = isReplacing
    ? "key_replacing"
    : troubleOf(status === "connected" ? record.last_error : record.reason);
  if (trouble !== undefined) {
    reasons.trouble = trouble;
  }
  if (status === "connected" && isMissed(record)) {
    reasons.check_pending = true;
  }
  // No check that costs something follows by itself (check.ts's paidDue). Only of an account that
  // waits for one: nothing ever worked, or its service's word stands against it.
  if (
    status === "connected" &&
    ((record.proved_at === undefined && record.key_worked_at === undefined) ||
      isRed(record)) &&
    record.check_retry === undefined &&
    record.paid_checks !== undefined
  ) {
    reasons.check_ended = true;
  }
  if (record.last_error !== undefined && record.last_error.id !== EARLIER.id) {
    reasons.last_error = fromSaying(record.last_error).text;
  }
  if (record.reason !== undefined && record.reason.id !== EARLIER.id) {
    reasons.reason = fromSaying(record.reason).text;
  }
  return reasons;
};

/**
 * What an answer says of a key nobody named: that its identity is connect's placeholder, and, while
 * it is connected and no request with it went through (nor its worker's report, for a key only its
 * worker can check), that nothing has checked it.
 */
const keyShown = (
  record: AccountRecord
): Pick<Account, "identity_unknown" | "key_unchecked"> => {
  if (!unnamedIdentity(record)) {
    return {};
  }
  return record.status === "connected" && keyNeverWorked(record)
    ? { identity_unknown: true, key_unchecked: true }
    : { identity_unknown: true };
};

/** What shows that a connected account works, and when that last was, as any row may say it. */
const proofShown = (
  record: AccountRecord,
  status: Account["status"],
  registered: readonly Service[]
): Pick<Account, "proof" | "proved_at"> => {
  const members = registered.filter(
    (service) => suiteOf(service) === record.service
  );
  const member = Option.getOrUndefined(
    pickService(bestToProve(members), record)
  );
  const shownProof: Types.Mutable<Pick<Account, "proof" | "proved_at">> = {};
  const at = provedAt(record, member);
  if (at !== undefined) {
    shownProof.proved_at = at;
  }
  if (status === "connected") {
    shownProof.proof = proofOf(record, member);
  }
  return shownProof;
};

/** How long a newer version may be out before the row says so: the browser starts anew most days. */
const NEWER_SAID_AFTER_MS = 24 * 3_600_000;

/** The version the browser last started an account's program with, while the account works. */
const programShown = (
  { program }: AccountRecord,
  status: Account["status"],
  at: number
): Pick<Account, "program"> => {
  if (program === undefined || status !== "connected") {
    return {};
  }
  const { newer, version } = program;
  return newer !== undefined &&
    at - Date.parse(newer.since) > NEWER_SAID_AFTER_MS
    ? { program }
    : { program: { version } };
};

/** Whether web-sessions kept a sign-in of the account that the site's check could not confirm. */
const unconfirmedShown = (
  record: AccountRecord
): Pick<Account, "not_confirmed"> =>
  record.status === "needs_sign_in" &&
  record.last_error?.id === "web-accounts.why.not-confirmed"
    ? { not_confirmed: true }
    : {};

/** Where connect is, from public_url and tailnet_url, as place.ts's ownPlace reads them. */
const placeHere = (base: string) =>
  tailnetUrl.pipe(Effect.map((tailnet) => placeOf(base, tailnet)));

// An address can become usable again without a new sign-in. Never mark the stored grant broken.
const blockedSite = (
  record: AccountRecord,
  place: Place,
  registered: readonly Service[]
) => {
  if (record.site === undefined) {
    return;
  }
  const members = registered
    .filter((service) => suiteOf(service) === record.service)
    .toSorted((a, b) => a.id.localeCompare(b.id));
  const service = pickService(members, record);
  return Option.isSome(service)
    ? siteRefusal(service.value, record.site, place)
    : undefined;
};

/** What refused requests wanted of the person, each with what its request does, as declared now. */
const askedShown = (
  { inputs_asked: asked = [] }: AccountRecord,
  registered: readonly Service[]
): Pick<Account, "inputs_asked"> => {
  const known = asked.flatMap(({ input, path }) => {
    const declared = registered
      .flatMap(({ api, id }) =>
        (api.inputs ?? []).map((each) => ({
          ...each,
          key: `${id}:${each.name}`,
        }))
      )
      .find((each) => each.key === input);
    if (declared === undefined) {
      return [];
    }
    const doing = declared.fills.find((fill) => fill.path === path)?.doing;
    return [doing === undefined ? { input } : { doing, input }];
  });
  return known.length === 0 ? {} : { inputs_asked: known };
};

/** The services an account has on whose API last said that it is switched off. */
const switchedOff = (record: AccountRecord, registered: readonly Service[]) => {
  const on = onOf(record);
  return registered.filter((service) => {
    const { switch: api } = service.api;
    return (
      api !== undefined &&
      // At another address since, it is asked nothing (api-states.ts): nothing is known of it.
      on[service.id] === boundOf(service) &&
      record.api_states?.[api.name]?.off === true
    );
  });
};

/**
 * Which of an account's services have their API switched off, and the page that switches it on: with
 * it what the suite's other accounts lack at the same app, whose project is theirs too, so that one
 * press is enough for them all.
 */
const apisOffShown = (
  record: AccountRecord,
  registered: readonly Service[],
  peers: readonly AccountRecord[]
): Pick<Account, "apis_off"> => {
  const off = switchedOff(record, registered);
  if (off.length === 0) {
    return {};
  }
  const ofApp = peers.filter(
    ({ client_id: client, service, status }) =>
      service === record.service &&
      client === record.client_id &&
      status === "connected"
  );
  const named = { services: off.map(({ id }) => id).toSorted() };
  const url = switchOnAt(
    [...off, ...ofApp.flatMap((peer) => switchedOff(peer, registered))],
    record.client_id
  );
  return { apis_off: url === undefined ? named : { ...named, url } };
};

const shown = (
  record: AccountRecord,
  base: string,
  place: Place,
  isDefault: boolean,
  registered: readonly Service[],
  peers: readonly AccountRecord[],
  /** Every account, of which the person's own beside this one say what is on for them there. */
  all: readonly AccountRecord[],
  at: number
) => {
  const member = registered.find(
    (service) => suiteOf(service) === record.service
  );
  const suite = member === undefined ? "Account" : suiteName(member);
  // An identity without a usable name falls back to its id. Some services explicitly
  // name the same field twice (an email address, for example).
  const fields = member?.identity;
  const idIsName = fields !== undefined && fields.name === fields.id;
  const placeholder = (other: AccountRecord) =>
    unnamedIdentity(other) ||
    (!idIsName && other.identity.name === other.identity.id) ||
    other.identity_hashed === true ||
    isVendorNumbered(other, registered) ||
    member?.auth.type === "web_session" ||
    // A sign-in named by the address it was given (an Identity Center portal's host) is named by
    // where it is, which can hold a directory id: not a name for the person to read.
    (other.site !== undefined && other.identity.name === other.site);
  const turnedOn = Object.keys(onOf(record)).toSorted();
  // A service nobody registers any more is neither left out nor withheld: there is none to add.
  const known = (ids: readonly string[] | undefined) =>
    (ids ?? []).filter(
      (id) =>
        !turnedOn.includes(id) &&
        registered.some(
          // A choice made on one list covers the suites kept apart from it too.
          (service) =>
            service.id === id &&
            appSuite(suiteOf(service)) === appSuite(record.service)
        )
    );
  const onBeside = onAmong(
    all.filter(
      (other) =>
        other.service !== record.service &&
        appSuite(other.service) === appSuite(record.service) &&
        samePerson(other, record)
    ),
    registered
  );
  const refusal = blockedSite(record, place, registered);
  // A pending tab says nothing about the account's last check.
  const status = refusal === undefined ? record.status : "needs_sign_in";
  const ends = accountEnds(
    { ...record, status },
    registered.filter(
      (service) =>
        suiteOf(service) === record.service && turnedOn.includes(service.id)
    ),
    at
  );
  const visible = {
    // Where a key or a session is kept is connect's to know: no answer names it.
    ...Struct.omit(record, [
      // Added separately where the account id is needed.
      "account_id",
      "api_states",
      "began_at",
      "key_ends_at",
      "key_renewal",
      "refresh_ends_at",
      "refresh_rolls",
      "renewal_refused_at",
      "web_app",
      "web_kept",
      "web_looks_again",
      "web_missed_since",
      "web_open",
      "web_pending",
      "web_start",
      "client_id",
      "client_ref",
      // Told to connect's own page alone (functions.ts, accountsFromVaultLive).
      "from_vault",
      "grant_generation",
      "identity_hashed",
      "identity_origin",
      // Told to connect's own page alone (functions.ts, listAccountsLive).
      "from_email",
      "inputs_ahead",
      "inputs_asked",
      "key_revision",
      "used_at",
      "first_no",
      "overruled_at",
      "paid_checks",
      "program",
      "key_worked_at",
      "check_retry",
      "last_error",
      "left_out",
      "left_out_marks",
      "origin",
      "on",
      "reason",
      "secret",
      "signed_in_at",
      // Told by the event alone, as its event_id.
      "status_id",
      "tools_for",
      "with_account",
      "not_for_account",
      "withheld",
    ]),
    ...choiceAfter(undefined, {
      asked: known([
        ...(record.withheld ?? []),
        ...(record.not_for_account ?? []),
      ]),
      notFor: known(record.not_for_account),
      // An old entry for what another account of theirs has on is no choice of theirs any more.
      leftOut: known(record.left_out).filter((id) => !onBeside.includes(id)),
      on: turnedOn,
    }),
    ...reasonsShown(record, status),
    ...keyShown({ ...record, status }),
    ...proofShown(record, status, registered),
    ...programShown(record, status, at),
    ...askedShown(record, registered),
    ...apisOffShown(record, registered, peers),
    ...unconfirmedShown(record),
    ...(ends === undefined ? undefined : { ends }),
    ...(isBeingRemoved(record) ? { removing: true as const } : undefined),
    status,
    default: isDefault,
    display_name: displayName(record, peers, suite, placeholder),
    identity: shownIdentity(record, isVendorNumbered(record, registered)),
    labels: record.labels ?? [],
    named: titleOf(record) !== undefined,
    services: turnedOn,
    // The link signs the account in again for what it has on.
    ...renewalFor(base, record, registered),
  } satisfies Account;
  return refusal === undefined
    ? visible
    : { ...visible, site_blocked: true as const, reason: refusal.text };
};

/** One record as anyone may see it. */
export const publicAccount = Effect.fnUntraced(function* publicAccount(
  record: AccountRecord
) {
  // The registry, read now: a stored reason names services by the names registered under them,
  // and an identity is shown as its suite's sign-in says.
  const registered = yield* services.list;
  const { all, fallback, records } = yield* accountsAndDefault(record.service);
  const base = yield* publicUrl;
  return shown(
    record,
    base,
    yield* placeHere(base),
    Option.isSome(fallback) && fallback.value.account === record.account,
    registered,
    records,
    all,
    yield* Clock.currentTimeMillis
  );
});

/** An account as connect's own page names it: with its title only where a call may use it. */
export const asCalled = Effect.fnUntraced(function* asCalled(row: Account) {
  const stored = yield* storedAccount(row);
  const [name] = yield* callNames(row.service, Option.toArray(stored));
  return name === undefined || name === row.account
    ? Struct.omit(row, ["title"])
    : { ...row, title: name };
});

/** Read the registry with the accounts: stored reasons use the names registered now. */
export const accountListing = Effect.gen(function* accountListing() {
  return yield* Effect.all(
    {
      base: publicUrl,
      all: accountsOf(),
      chosen: defaults.list,
      registered: services.list,
    },
    { concurrency: "unbounded" }
  );
});

/** Every account, of one service or of all, as anyone may see them. */
export const publicAccounts = Effect.fnUntraced(function* publicAccounts(
  service?: string,
  otherAccounts?: ReadonlyMap<string, readonly Pick<Account, "account">[]>,
  listing?: Effect.Success<typeof accountListing>
) {
  const { base, all, chosen, registered } = listing ?? (yield* accountListing);
  // A sign-in for agents is no account of its own: only the page is told of it, for its account's row.
  const seesOwn = yield* SeesOwn;
  const records = all.filter(
    (record) =>
      (service === undefined || record.service === service) &&
      (!isForAgents(record.service) ||
        (seesOwn &&
          registered.some((each) => suiteOf(each) === record.service)))
  );
  const place = yield* placeHere(base);
  const at = yield* Clock.currentTimeMillis;
  return records.map((record) => {
    const mine = records.filter((other) => other.service === record.service);
    const others = otherAccounts?.get(record.service);
    const fallback = defaultFrom(
      Option.fromNullishOr(
        chosen.find((entry) => entry.service === record.service)?.account
      ),
      others === undefined ? mine : accountChoices(mine, others)
    );
    const row = shown(
      record,
      base,
      place,
      Option.isSome(fallback) && fallback.value.account === record.account,
      registered,
      mine,
      all,
      at
    );
    // The id for a choice must come from this very listing, even if a name changes hands.
    return seesOwn && agentsSuiteOf(record.service) !== undefined
      ? { ...row, ...Struct.pick(record, ["account_id"]) }
      : row;
  });
});

/**
 * Tells the engine of a change of an account. A sign-in for agents is told to nobody but the page,
 * which reads its rows again: to everybody else there is no such account.
 */
const tell = (event: AccountEvent) =>
  isForAgents(event.service)
    ? rereadPages
    : Announce.pipe(Effect.flatMap((announce) => announce.send(event)));

/**
 * The account stopped working and only a person can fix it. Recorded once: the record says why
 * in words for a person (`reason`) and for whoever debugs it (`detail`), and the rest of the
 * engine is told so it can reach the person. An account that already waits is left as it is.
 */
export const needsSignIn = Effect.fnUntraced(function* needsSignIn(
  record: AccountRecord,
  serviceName: string,
  reason: Said,
  detail?: Said,
  /** Only while the stored record is still one this accepts, read in the same compare-and-set. */
  onlyIf?: (current: AccountRecord) => boolean
) {
  const at = yield* now;
  const url = yield* linkOf(record);
  // Built on the record as it is stored when it is written, so nothing written meanwhile (an
  // Amazon record's customer id moved out, an account id given) is put back as it was.
  const marked = yield* modifyAccount(record, (current) =>
    current.status === "needs_sign_in" ||
    (onlyIf !== undefined && !onlyIf(current))
      ? Option.none()
      : Option.some({
          ...Struct.omit(current, MISSES),
          checked_at: at,
          ...(detail === undefined ? {} : { last_error: sayingOf(detail) }),
          reason: sayingOf(reason),
          status: "needs_sign_in" as const,
        })
  );
  if (Option.isNone(marked)) {
    return url;
  }
  yield* tell({
    account: record.account,
    at,
    event_id: eventIdOf(marked.value.after, "needs_sign_in"),
    message: `${serviceName} (${calledOf(marked.value.after)}) needs you to sign in again. ${reason.text}`,
    reason: reason.text,
    service: record.service,
    sign_in_url: url,
    status: "needs_sign_in",
  });
  return url;
});

/**
 * Why a person may not be connected under a name, if they may not: the name is someone else's,
 * or the person already has another name in the suite. The same rules hold for a sign-in, a key
 * and an account rebuilt from the store. `person` is the id the service gave, which an Amazon
 * device record that holds its opaque id is compared by (personMatcher).
 */
export const personConflict = (
  records: readonly AccountRecord[],
  account: string,
  person: string,
  /** For a service with sites: a person is one per site, so only accounts of this one count. */
  site?: string,
  /**
   * For an Amazon device sign-in, whose records may hold the person's opaque id instead of the
   * id (personMatcher). Every other sign-in compares the id itself.
   */
  amazonDevice = false
):
  | { readonly kind: "wrong_person"; readonly record: AccountRecord }
  | { readonly kind: "already_connected"; readonly record: AccountRecord }
  | undefined => {
  const isPerson = personMatcher(person, amazonDevice);
  const existing = records.find((record) => record.account === account);
  if (existing !== undefined && !isPerson(existing)) {
    return { kind: "wrong_person", record: existing };
  }
  const same = records.find(
    (record) =>
      isPerson(record) && record.account !== account && record.site === site
  );
  return same === undefined
    ? undefined
    : { kind: "already_connected", record: same };
};

/**
 * Tell the engine an account works. `record` may be the caller's copy, so the id of its status is
 * read anew; a read that fails costs only that id, never a sign-in that is saved already.
 */
export const announceConnected = Effect.fnUntraced(function* announceConnected(
  name: string,
  record: AccountRecord,
  at: string,
  detail = ""
) {
  const stored = yield* readStoredAccount(record.service, record.account);
  yield* tell({
    account: record.account,
    at,
    event_id: eventIdOf(presentIn(stored), "connected"),
    message: `${name} (${calledOf(record)}) is connected${detail}.`,
    service: record.service,
    sign_in_url: yield* linkOf(record),
    status: "connected",
  });
  // Connecting may not have asked the service anything, nor whether its APIs are switched on: that is
  // asked now, not at the next round.
  yield* checkSoon(record);
});
