// An account's sign-in as it is stored, and the one place it is renewed. A token that is about to
// run out, or that the service just refused, is traded for a new one here, one renewal at a time
// per account. A service that replaces the refresh token at every renewal will not give a lost
// one again, so once a renewal has been asked for, its result is never dropped.
import { createHash, randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schedule,
  Semaphore,
  Stream,
  Struct,
} from "effect";
import type { Types } from "effect";

import {
  keyNeverWorked,
  sameAccount,
  sameKey,
  linkOf,
  needsSignIn,
  signedInAt,
  signInBinding,
  onOf,
  pickService,
  boundOf,
  publicUrl,
  signInUrl,
  membersOf,
  storedAccount,
  suiteOf,
  changeAccount,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { DeviceGrants } from "./amazon-identity.ts";
import type { DeviceFacts, DurableDevice } from "./amazon-identity.ts";
import { Amazon, profileOf } from "./amazon.ts";
import {
  CheckingAccount,
  firstNo,
  LONGEST_WAIT_MS,
  missedCheck,
  missedRead,
  RED_AGAIN_MS,
  REFUSED_FOR_MS,
  SECOND_NO_MS,
} from "./check-retry.ts";
import {
  amazonDomain,
  isAmazon,
  isCenter,
  isPin,
  signsIn,
} from "./contracts.ts";
import type {
  MachineService,
  Service,
  ServiceUnavailable,
  SignedInService,
  SignInRequired,
} from "./contracts.ts";
import { credentialParts } from "./credential-parts.ts";
import { refreshEnd } from "./ends.ts";
import {
  fromSaid,
  oauthRejected,
  oauthUnavailable,
  signInRequired,
  tokenStoreFailed,
  unavailable as serviceUnavailable,
} from "./failures.ts";
import {
  decodeGrant,
  DISCARDED,
  leftPending,
  encodeGrant,
  expiry,
  extrasOf,
  grantOf,
  scopeSet,
  askedScopes,
} from "./grant.ts";
import type { Grant, GrantExtras, Written } from "./grant.ts";
import { IdentityCenter } from "./identity-center.ts";
import {
  boundClient,
  clientBinding,
  clientsOf,
  LEGACY_REF,
} from "./oauth-clients.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import { OAuth } from "./oauth.ts";
import type { Tokens } from "./oauth.ts";
import { rereadPages } from "./pages-reread.ts";
import { ownPlace } from "./place.ts";
import {
  APP_SECRET_GONE,
  bestToProve,
  isRed,
  lacksAppSecret,
  proofKept,
  refusesAccount,
  RENEWAL_FAILS,
  RENEWAL_REFUSED,
  troubleOf,
} from "./proof.ts";
import {
  codeOf,
  fromSaying,
  nameOf,
  say,
  sayingOf,
  suiteNameOf,
} from "./said.ts";
import type { Code, Said } from "./said.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { siteRefusal } from "./sites.ts";
import type { TokenStoreFailed } from "./token-store-failed.ts";
import {
  accountOf,
  deniedRead,
  keyName,
  tokenName,
  TokenStore,
} from "./token-store.ts";

/** The longest a refresh token rests before a scheduled check uses it. */
const REST_MS = 7 * 86_400_000;

/**
 * Whether a service replaces its refresh token at every renewal. Identity Center's and an Amazon
 * device's keep it.
 */
const rotates = (service: SignedInService) =>
  service.auth.type === "oauth2" &&
  service.auth.rotating_refresh_tokens === true;

/** The scopes a sign-in to a service asks for: an OAuth app's, or Identity Center's. */
const askedBy = (member: Service): readonly string[] =>
  member.auth.type === "oauth2" || member.auth.type === "aws_identity_center"
    ? askedScopes(member.auth)
    : [];

// The store's own message is iii's secrets worker's text, so only the fact is said.
const unavailable = (service: string) => (failure: TokenStoreFailed) =>
  serviceUnavailable(
    service,
    deniedRead(failure) ? fromSaid(failure) : say("credentials.store-silent")
  );

interface OAuthBinding {
  readonly address: string;
  readonly clientRef: string | undefined;
}

export interface CredentialsShape {
  /**
   * A token the service should accept for this account. `rejected` is a token the service just
   * refused: it is never handed back, so the caller gets a newer one or a failure. With `exact`,
   * only a sign-in that says it is this account's, by its id, at the address the record has.
   */
  readonly token: (
    service: Service,
    record: AccountRecord,
    rejected?: Redacted.Redacted,
    exact?: boolean
  ) => Effect.Effect<
    Redacted.Redacted,
    SignInRequired | ServiceUnavailable,
    AccountsEnv | CurrentSettings
  >;
  /**
   * Whether connect still holds a client's own token (client_credentials) in memory: the one
   * `token` handed out for this account, with when it ends in Unix milliseconds only when the
   * service said so. None for any other token.
   */
  readonly machineHeld: (
    record: Pick<AccountRecord, "account" | "service">,
    token: Redacted.Redacted
  ) => Effect.Effect<Option.Option<{ readonly ends?: number }>>;
  /**
   * A client's own token held for this account. Given to `token` as rejected, it asks the service
   * for another, which a check of such an account is; the one held stays until there is one.
   */
  readonly machineTokenOf: (
    record: Pick<AccountRecord, "account" | "service">
  ) => Effect.Effect<Redacted.Redacted | undefined>;
  /**
   * A token from the stored sign-in for a record that is not, or not yet, the stored one: an
   * account that waits for a person, or one about to be made. Nothing is written about the
   * account, whatever the outcome.
   */
  readonly trial: (
    service: Service,
    record: AccountRecord,
    /** For a client of its own: ask the service now, never answer with a token held already. */
    fresh?: boolean
  ) => Effect.Effect<
    Redacted.Redacted,
    SignInRequired | ServiceUnavailable,
    AccountsEnv | CurrentSettings
  >;
  /**
   * Store the tokens of a finished sign-in, replacing whatever was stored, marked pending and as
   * the account's: what it answers says when they expire and which write it was, which the sign-in
   * accepts once its account is saved, or takes back (keep-renewal.ts).
   */
  readonly save: (
    service: string,
    account: string,
    clientId: string,
    tokens: Tokens,
    /** The service keeps its refresh token: a sign-in that returns none keeps the stored one. */
    keeps: boolean,
    signIn: {
      /** The account id of the account the sign-in is for. */
      readonly accountId: string;
      /**
       * The account was there when the sign-in checked it: a grant written for another account id
       * is never written over (that account's own sign-in finished meanwhile), and nothing is
       * written (`written` none).
       */
      readonly existed?: boolean;
      /** A fresh OAuth consent may reuse a refresh token only for this binding. */
      readonly oauth?: OAuthBinding;
      /**
       * Kept with the tokens: an Identity Center sign-in's client, or an Amazon device's keys and
       * facts.
       */
      readonly extras?: GrantExtras;
    }
  ) => Effect.Effect<
    {
      readonly expiry: Pick<
        AccountRecord,
        "expires_at" | "refresh_ends_at" | "refresh_rolls"
      >;
      readonly written: Written | undefined;
    },
    ServiceUnavailable,
    AccountsEnv
  >;
  /**
   * Take the pending mark off the grant a sign-in wrote, once its account is saved: whether the
   * grant under the name is still that write's (and is now accepted).
   */
  readonly accept: (
    written: Written
  ) => Effect.Effect<boolean, ServiceUnavailable>;
  /**
   * Take back the grant a sign-in wrote, and only that: replaced by DISCARDED while the grant under
   * the name is still that write's, left alone when another write has replaced it (`replaced`) or
   * nothing is there (`gone`).
   */
  readonly discard: (
    written: Written
  ) => Effect.Effect<"discarded" | "replaced" | "gone", ServiceUnavailable>;
  /** The grants still marked pending, with which write each is and whose. */
  readonly pendingGrants: Effect.Effect<
    readonly {
      readonly written: Written;
      readonly accountId: string | undefined;
      readonly writtenAt: number | undefined;
    }[],
    ServiceUnavailable
  >;
  /** The device an account's stored sign-in registered as, for an Amazon device sign-in. */
  readonly device: (
    service: string,
    account: string
  ) => Effect.Effect<Option.Option<DeviceFacts>, ServiceUnavailable>;
  /**
   * Whether a credential handed out before is still the one the account holds: its key as kept now,
   * or the token of its last renewal. Asks no service and renews nothing.
   */
  readonly holds: (
    service: Service,
    record: AccountRecord,
    credential: Redacted.Redacted
  ) => Effect.Effect<
    boolean,
    SignInRequired | ServiceUnavailable,
    AccountsEnv | CurrentSettings
  >;
  /** The current grant's scopes for the Allow page, never its tokens. */
  readonly reviewScopes: (
    record: AccountRecord
  ) => Effect.Effect<Option.Option<readonly string[]>, ServiceUnavailable>;
  /** Whether a sign-in is stored for the account, and the OAuth client it says it belongs to. */
  readonly stored: (
    service: string,
    account: string
  ) => Effect.Effect<
    Option.Option<{
      readonly clientId: string | undefined;
      readonly scopes: readonly string[] | undefined;
      /** The account the grant is for, when it says. */
      readonly accountId: string | undefined;
      /** The write that made it, when it says. */
      readonly generation: string | undefined;
      /** Written by a sign-in not yet accepted, or refused: never enough to make an account. */
      readonly pending: boolean;
    }>,
    ServiceUnavailable
  >;
  /**
   * The account stopped working for a reason only a person can fix. Recorded and announced
   * once, however many calls find out at the same moment. Answers the sign-in link.
   */
  readonly broken: (
    service: Service,
    record: AccountRecord,
    reason: Said,
    detail?: Said,
    /** Only the account itself is marked, never another that has its name by now. */
    exact?: boolean
  ) => Effect.Effect<string, never, AccountsEnv>;
  /**
   * Forget an account's sign-in. With its account id, only a grant written for that account (or one
   * from before grants named theirs) is taken back, never a sign-in under the name since.
   */
  readonly forget: (
    service: string,
    account: string,
    accountId?: string
  ) => Effect.Effect<void, ServiceUnavailable>;
  /** Move a sign-in to another account name, as it is, without asking the service. */
  readonly move: (
    service: string,
    from: string,
    to: string
  ) => Effect.Effect<void, ServiceUnavailable>;
}

export class Credentials extends Context.Service<
  Credentials,
  CredentialsShape
>()("connect/Credentials") {}

/** Whether a grant is the account's: written for its id, or from before either said whose. */
const ownGrant = (grant: Grant, record: AccountRecord) =>
  grant.account_id === undefined ||
  record.account_id === undefined ||
  grant.account_id === record.account_id;

/**
 * Whether a grant says it is the account's. Stricter than `ownGrant`, which lets one from before
 * grants named their account through.
 */
const provenGrant = (grant: Grant, record: AccountRecord) =>
  record.account_id !== undefined && grant.account_id === record.account_id;

/** Whether the account stored under the name is still the one read, at the same address. */
const stillThatAccount = (stored: AccountRecord, record: AccountRecord) =>
  record.account_id !== undefined &&
  stored.account_id === record.account_id &&
  stored.site === record.site &&
  stored.region === record.region;

/**
 * Whether what one call learned may be written on the record now under the name. For an exact
 * account only on its own: the name may have gone to another since.
 */
const mayWrite = (
  current: AccountRecord,
  record: AccountRecord,
  exact: boolean | undefined
) => exact !== true || sameAccount(current, record);

/** What is said of a renewal refused once, without an error that says why. */
const notRenewed = (service: Service) =>
  say(RENEWAL_REFUSED, { service: nameOf(service) });

/** Where the pause of a client that gets its own tokens is kept. */
const machineName = ({
  account,
  service,
}: Pick<AccountRecord, "account" | "service">) =>
  `machine:${tokenName(service, account)}`;

/** And once it counts. */
const notRenewable = (service: Service) =>
  say(RENEWAL_FAILS, { service: nameOf(service) });

/** The service of its suite that shows whether an account works: the page reads its proof there. */
const provedAtMember = (service: Service, record: AccountRecord) =>
  membersOf(record.service).pipe(
    Effect.map((members) =>
      Option.getOrElse(pickService(bestToProve(members), record), () => service)
    )
  );

/**
 * Changes what an account's record says of its renewals. When that changes how its row reads, an
 * open page is told, once: a request may be what found it, and no check follows for a while. A
 * check tells the page itself.
 */
const noteRenewal = (
  record: AccountRecord,
  change: (current: AccountRecord) => AccountRecord
) =>
  Effect.gen(function* notesRenewal() {
    const changed = yield* changeAccount(record, change);
    if (Option.isNone(changed) || (yield* CheckingAccount)) {
      return;
    }
    const { after, before } = changed.value;
    if (
      isRed(after) !== isRed(before) ||
      troubleOf(after.last_error) !== troubleOf(before.last_error)
    ) {
      yield* rereadPages;
    }
  });

/** Whether the first no on an account's record is its token endpoint's. */
const ofRenewal = ({ first_no: first }: Pick<AccountRecord, "first_no">) =>
  first?.of === "renewal" || first?.of === "renewal_403";

/** What stays of an account's troubles once its sign-in was renewed: what a check of it came to. */
const renewalStands = (account: AccountRecord): AccountRecord => {
  const renewed = ofRenewal(account)
    ? Struct.omit(account, ["check_retry", "first_no"])
    : account;
  return renewed.last_error?.id.startsWith("check.") === true
    ? renewed
    : Struct.omit(renewed, ["last_error"]);
};

/** Whether a check now is the one a store that did not answer is tried again with. */
const retriesStore = (
  checking: boolean,
  { check_retry: retry }: AccountRecord
) => checking && retry?.store === true;

/** The account for a log line, left out where the caller named it by its id. */
const named = (record: AccountRecord, exact: boolean | undefined) =>
  exact === true ? "" : ` of ${record.account}`;

/** Only the secret grant of a sign-in needing Review keeps the full scope answer. */
const renewedReview = (grant: Grant, tokens: Tokens) =>
  grant.review_scopes === undefined ||
  Option.isNone(tokens.scopes) ||
  JSON.stringify(scopeSet(grant.review_scopes)) ===
    JSON.stringify(scopeSet(tokens.scopes.value))
    ? undefined
    : tokens.scopes.value;

/** Earlier grants lack the full scope list. The account keeps only requested scopes. */
const scopesToShow = (grant: Grant, record: AccountRecord) => {
  const scopes = grant.review_scopes;
  if (
    scopes === undefined ||
    !ownGrant(grant, record) ||
    grant.generation !== record.grant_generation ||
    scopes.some(
      (scope) =>
        scope.includes(grant.access_token) ||
        (grant.refresh_token !== undefined &&
          scope.includes(grant.refresh_token))
    )
  ) {
    return Option.none<readonly string[]>();
  }
  return Option.some(scopes);
};

/**
 * Whether a grant may be renewed for an account: the account's own, and for a trial (an account
 * not yet the stored one) never one still pending.
 */
const renewable = (
  grant: Option.Option<Grant>,
  record: AccountRecord,
  trial: boolean
): grant is Option.Some<Grant> =>
  Option.isSome(grant) &&
  ownGrant(grant.value, record) &&
  !(trial && grant.value.pending === true);

/** An app can learn its address after a grant was issued. Only the account records where it signed in. */
const sameOAuthGrant = (
  binding: OAuthBinding,
  record: AccountRecord | undefined,
  grant: Grant
) =>
  record !== undefined &&
  record.signed_in_at === binding.address &&
  record.client_id === grant.client_id &&
  (record.client_ref === binding.clientRef ||
    (record.client_ref === undefined && binding.clientRef === LEGACY_REF)) &&
  record.grant_generation === grant.generation &&
  grant.pending !== true &&
  ownGrant(grant, record);

/** What a grant taken back becomes: none, which `settle` writes as DISCARDED. */
const takenBack = (): undefined => undefined;

/** How many times taking back or accepting a sign-in's write reads again after a write came between. */
const SETTLE_TRIES = 3;

/** How long a client's own token whose end the service did not give is used before asking again. */
const UNSTATED_SECONDS = 3600;

const credentialsOnly: Layer.Layer<
  Credentials,
  never,
  OAuth | TokenStore | IdentityCenter | Amazon
> = Layer.effect(
  Credentials,
  Effect.gen(function* credentials() {
    const store = yield* TokenStore;
    const oauth = yield* OAuth;
    const center = yield* IdentityCenter;
    const amazon = yield* Amazon;
    // The last grant read or written per name, so a request does not read the store each time.
    const remembered = new Map<string, Grant>();
    // Renewed grants the store has not taken. They are newer than the store, so they are used
    // and offered to it again on every call, and once more when the worker stops.
    const unsaved = new Map<string, Grant>();
    // The value last read from or written to the store per name, exactly as stored: what a write
    // is conditional on when the store cannot be read (its backend away), so a renewal still lands.
    const lastStored = new Map<string, Redacted.Redacted>();
    /** The store's value under `name`, remembered as read. */
    const readStored = (name: string) =>
      store.read(name).pipe(
        Effect.tap((value) =>
          Effect.sync(() => {
            if (Option.isSome(value)) {
              lastStored.set(name, value.value);
            }
          })
        )
      );
    /**
     * Put a grant the service refused to renew in the store, only over the same sign-in: its access
     * token works on and may have been in memory only. It is not the newest there can be: a refusal
     * may mean another writer renewed it and stored what came of it, which stays. False when it did.
     * A store that is away changes nothing, and the grant is not offered to it again.
     */
    const keepRefused = (name: string, grant: Grant) =>
      Effect.gen(function* keeping() {
        const there = yield* readStored(name);
        const stored = there.pipe(
          Option.flatMap((value) => decodeGrant(Redacted.value(value)))
        );
        if (
          Option.isNone(stored) ||
          stored.value.refresh_token !== grant.refresh_token ||
          stored.value.generation !== grant.generation
        ) {
          return false;
        }
        if (stored.value.access_token === grant.access_token) {
          return true;
        }
        const value = Redacted.make(encodeGrant(grant));
        const written = yield* store.write(name, value, there);
        if (written) {
          lastStored.set(name, value);
        }
        return written;
      }).pipe(
        // Each try reads and compares again, so none can write over what came meanwhile.
        Effect.retry({ times: 2 }),
        Effect.catchTag("TokenStoreFailed", () => Effect.succeed(true))
      );

    const locks = new Map<string, Semaphore.Semaphore>();
    const lockOf = (name: string) => {
      const existing = locks.get(name);
      if (existing !== undefined) {
        return existing;
      }
      const created = Semaphore.makeUnsafe(1);
      locks.set(name, created);
      return created;
    };

    /**
     * Put a grant in the store over whatever is there. It is the newest there can be: the
     * service has already replaced the refresh token it came from. A store that will not take
     * it does not fail the call; the grant is kept here and offered again.
     */
    const persist = (name: string, grant: Grant, exact?: boolean) => {
      const heldAs = exact === true ? "" : ` (${name})`;
      return Effect.gen(function* persistGrant() {
        const value = Redacted.make(encodeGrant(grant));
        const write = Effect.gen(function* overwrite() {
          // A store that cannot be read is written against the value last seen there: the write
          // still lands only if nothing else replaced it meanwhile.
          const expected = yield* readStored(name).pipe(
            Effect.catchTag("TokenStoreFailed", (failure) => {
              const last = lastStored.get(name);
              return last === undefined
                ? Effect.fail(failure)
                : Effect.succeed(Option.some(last));
            })
          );
          const written = yield* store.write(name, value, expected);
          if (written) {
            lastStored.set(name, value);
          }
          return written;
        });
        // The write is conditional on what was just read; losing twice means a third writer.
        const written = (yield* write) || (yield* write);
        if (written) {
          unsaved.delete(name);
        } else {
          unsaved.set(name, grant);
          yield* Effect.logError(
            `a renewed sign-in${heldAs} is held in memory: the token store kept changing`
          );
        }
      }).pipe(
        Effect.retry({
          schedule: Schedule.exponential("200 millis"),
          times: 2,
        }),
        Effect.catchTag("TokenStoreFailed", () =>
          Effect.logError(
            `a renewed sign-in${heldAs} is held in memory: the token store refused it`
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                unsaved.set(name, grant);
              })
            )
          )
        )
      );
    };

    // One more offer when the worker stops, unless a newer grant has taken its place.
    yield* Effect.addFinalizer(() =>
      Effect.forEach(
        [...unsaved],
        ([name, grant]) =>
          Effect.suspend(() =>
            unsaved.get(name) === grant ? persist(name, grant) : Effect.void
          ).pipe(Semaphore.withPermits(lockOf(name), 1)),
        { discard: true }
      )
    );

    // A service that could not be reached is not asked again by every call that follows: each
    // try may spend the refresh token, and only the first can be answered if it did.
    const cooling = new Map<
      string,
      { readonly reason: Said; readonly until: number; readonly wait: number }
    >();

    // The store reports every change; what is remembered for that name is no longer trusted.
    yield* store.changes.pipe(
      Stream.runForEach((name) =>
        Effect.sync(() => {
          remembered.delete(name);
        })
      ),
      Effect.forkScoped
    );

    /**
     * Whether a scheduled check renews a grant whose access token still works: its refresh token
     * was not used for a week. Some services drop one that rests for a month (Zendesk's default),
     * and an access token of thirty days, or of no stated end, would let it rest that long.
     */
    const rested = Effect.fnUntraced(function* rested(
      grant: Grant,
      record: AccountRecord
    ) {
      return (
        (yield* CheckingAccount) &&
        grant.refresh_token !== undefined &&
        (yield* Clock.currentTimeMillis) -
          Date.parse(
            // One refused is asked again a week later: the refusal may not have been for good.
            record.renewal_refused_at ??
              record.renewed_at ??
              record.connected_at
          ) >=
          REST_MS
      );
    });

    const usable = Effect.fnUntraced(function* usable(
      grant: Grant,
      rejected: Redacted.Redacted | undefined,
      /** How long ahead of its end a token is renewed, in seconds: the setting's, unless given. */
      within?: number
    ) {
      if (
        rejected !== undefined &&
        Redacted.value(rejected) === grant.access_token
      ) {
        return false;
      }
      if (grant.expires_at === undefined) {
        return true;
      }
      const ahead = within ?? (yield* settings.get).renew_ahead_seconds;
      const at = yield* Clock.currentTimeMillis;
      return grant.expires_at - at > ahead * 1000;
    });

    const waiting = Effect.fnUntraced(function* waiting(record: AccountRecord) {
      return signInRequired({
        account: record.account,
        reason:
          record.reason === undefined
            ? say("credentials.stopped-working")
            : fromSaying(record.reason),
        service: record.service,
        sign_in_url: yield* linkOf(record),
      });
    });

    /**
     * For a caller that named one exact account, when what is stored is not provably its own. It
     * says nothing about the account under the name, which is not marked: other calls may use it.
     */
    const notThatAccount = Effect.fnUntraced(function* notThatAccount(
      record: AccountRecord
    ) {
      return yield* signInRequired({
        account: record.account,
        reason: say("credentials.no-sign-in"),
        service: record.service,
        sign_in_url: yield* linkOf(record),
      });
    });

    const provenIfExact = (
      exact: boolean | undefined,
      grant: Grant,
      record: AccountRecord
    ) =>
      exact === true && !provenGrant(grant, record)
        ? notThatAccount(record)
        : Effect.void;

    /** Whether the service is turned on for the account, at the address it was turned on for. */
    const turnedOn = Effect.fnUntraced(function* turnedOn(
      service: Service,
      record: AccountRecord
    ) {
      const origin = onOf(record)[service.id];
      if (origin !== undefined) {
        return origin === boundOf(service);
      }
      return yield* signInRequired({
        account: record.account,
        reason: say("credentials.not-turned-on", { service: nameOf(service) }),
        service: record.service,
        sign_in_url: signInUrl(yield* publicUrl, service.id, record.account),
      });
    });

    // A wait longer than it was given means the clock moved back. A failed
    // client secret read never reached the provider, so a recovery can retry it.
    const coolingReason = (
      name: string,
      at: number,
      retryingStore: boolean
    ) => {
      const cool = cooling.get(name);
      if (
        cool === undefined ||
        cool.until <= at ||
        cool.until - at > cool.wait
      ) {
        return;
      }
      return retryingStore && missedRead(sayingOf(cool.reason))
        ? undefined
        : cool.reason;
    };

    /**
     * The token endpoint answered a renewal with a no that names no error that ends the sign-in, so
     * it may pass. It counts when it is said again: a 403 five minutes after the first, any other a
     * day after. Only with no token left to use: while one works, a renewal's refusal is not even
     * noted. Then the account shows as an error, but its
     * sign-in is kept and asked for again until it is renewed. The first is kept on the account, so
     * a restart does not forget it. A 403 is asked about again no sooner than its second look.
     * What callers are told, which is never to sign in again.
     */
    const renewalNo = Effect.fnUntraced(function* renewalNo(
      service: Service,
      record: AccountRecord,
      {
        mayKeep,
        name,
        reason,
        refusal,
      }: {
        /** Whether what this call learned may be written on the record now. */
        readonly mayKeep: (current: AccountRecord) => boolean;
        /** Where its pause is kept. */
        readonly name: string;
        readonly reason: Said;
        readonly refusal: "bare_403" | "refused";
      }
    ) {
      const at = yield* Clock.currentTimeMillis;
      const { renew_again_seconds: soon } = yield* settings.get;
      const bare = refusal === "bare_403";
      const of = bare ? ("renewal_403" as const) : ("renewal" as const);
      /** What is said of it, by whether it counts. */
      const words = (counts: boolean): Said => {
        if (counts) {
          return notRenewable(service);
        }
        return bare ? notRenewed(service) : reason;
      };
      let next = at + SECOND_NO_MS;
      let counted = false;
      const member = yield* provedAtMember(service, record);
      yield* noteRenewal(record, (stored) => {
        if (stored.status !== "connected" || !mayKeep(stored)) {
          return stored;
        }
        const current = { ...stored, ...proofKept(stored, member) };
        const before = firstNo(current.first_no, at);
        // A 403 is the second only of a 403; any other no, of whichever came first.
        const first =
          before !== undefined && (bare ? before.of === of : ofRenewal(current))
            ? before
            : { at: new Date(at).toISOString(), of };
        const second =
          Date.parse(first.at) + (bare ? SECOND_NO_MS : REFUSED_FOR_MS);
        const again = at >= second;
        counted = current.last_error?.id === RENEWAL_FAILS || again;
        next = again ? at + SECOND_NO_MS : second;
        const said: Types.Mutable<AccountRecord> = {
          ...current,
          first_no: first,
          last_error:
            (refusesAccount(current) ? current.last_error : undefined) ??
            sayingOf(words(counted)),
        };
        if (counted || bare) {
          said.check_retry = {
            attempts: 1,
            early: true,
            next: counted ? at + RED_AGAIN_MS : next,
            store: false,
          };
        }
        return said;
      });
      const pause = bare ? next - at : soon * 1000;
      const told = words(counted);
      cooling.set(name, { reason: told, until: at + pause, wait: pause });
      return told;
    });

    // A key the person keeps in the secret store: read at each use, so a changed key is seen.
    // A trial (`quiet`) says nothing about the account, as with a renewal.
    const key = Effect.fnUntraced(function* key(
      service: Service,
      record: AccountRecord,
      rejected: Redacted.Redacted | undefined,
      quiet: boolean,
      fresh?: boolean
    ) {
      const fail = Effect.fnUntraced(function* fail(reason: Said) {
        const url = quiet
          ? yield* linkOf(record)
          : yield* needsSignIn(
              record,
              service.name,
              reason,
              undefined,
              (current) => sameKey(current, record)
            );
        return yield* signInRequired({
          account: record.account,
          reason,
          service: record.service,
          sign_in_url: url,
        });
      });
      const serviceName = nameOf(service);
      if (!(yield* turnedOn(service, record))) {
        return yield* fail(
          say("credentials.key-moved", { service: serviceName })
        );
      }
      // A client's own token that was refused is only stale: a fresh one is asked for below.
      if (
        rejected !== undefined &&
        service.auth.type !== "client_credentials"
      ) {
        // A token comes back refused only after a 401. A key nobody could check that is refused
        // the first time it is used never worked: said as that, with what to do.
        return yield* fail(
          say(
            keyNeverWorked(record)
              ? "credentials.key-refused-first-use"
              : "credentials.key-refused",
            { service: serviceName }
          )
        );
      }
      // What the credential is made from, read where grantOf reads it (credential-parts.ts).
      const parts = credentialParts(record);
      const name = keyName(parts.secret);
      if (name === undefined) {
        return yield* fail(say("credentials.no-key"));
      }
      const value = yield* store
        .read(name)
        .pipe(Effect.mapError(unavailable(service.id)));
      if (Option.isNone(value)) {
        return yield* fail(say("credentials.key-missing"));
      }
      // A key or a client goes only where it was linked to sign in: a description registered
      // again with another token endpoint, or turned from a key into a client, gets nothing.
      if (
        (service.auth.type === "client_credentials" ||
          record.signed_in_at !== undefined) &&
        record.signed_in_at !== signedInAt(service)
      ) {
        return yield* fail(
          say("credentials.key-issuer-moved", { service: serviceName })
        );
      }
      if (service.auth.type === "client_credentials") {
        if (parts.user === undefined) {
          return yield* fail(say("credentials.no-client-id"));
        }
        const machine: MachineService = { ...service, auth: service.auth };
        return yield* machineToken(
          machine,
          record,
          parts.user,
          value.value,
          rejected,
          fresh === true
        ).pipe(
          // Both are connect's own failures (oauth.ts), in its words.
          Effect.catchTag("OAuthRejected", (failure) =>
            fail(
              say("credentials.client-refused", {
                reason: fromSaid(failure),
                service: serviceName,
              })
            )
          ),
          Effect.catchTag("OAuthUnavailable", (failure) =>
            Effect.gen(function* notNow() {
              const { refusal } = failure;
              if (refusal === undefined) {
                return yield* serviceUnavailable(service.id, fromSaid(failure));
              }
              // A client tried before it is kept is refused at once: no account is lost by it.
              if (quiet) {
                return yield* fail(
                  say("credentials.client-refused", {
                    reason: fromSaid(failure),
                    service: serviceName,
                  })
                );
              }
              const told = yield* renewalNo(service, record, {
                mayKeep: (current) => sameKey(current, record),
                name: machineName(record),
                reason: fromSaid(failure),
                refusal,
              });
              return yield* serviceUnavailable(service.id, told);
            })
          )
        );
      }
      // Basic auth sends the key with the account's user; the two are put together here.
      if (service.auth.type === "api_key" && service.auth.in === "basic") {
        return parts.user === undefined
          ? yield* fail(say("credentials.no-user"))
          : Redacted.make(`${parts.user}:${Redacted.value(value.value)}`);
      }
      return value.value;
    });

    // Tokens of clients that get their own, in memory only: a restart asks for a new one.
    const machines = new Map<
      string,
      {
        readonly token: Redacted.Redacted;
        /** When it is asked for again, ahead of its end. */
        readonly until: number;
        /** When the service said it ends; undefined when it did not say. */
        readonly ends: number | undefined;
      }
    >();
    const machineToken = (
      service: MachineService,
      record: AccountRecord,
      clientId: string,
      clientSecret: Redacted.Redacted,
      rejected: Redacted.Redacted | undefined,
      fresh: boolean
    ) => {
      // One token per account, for the endpoint and secret it was asked with: a changed secret or
      // address asks again, and no account is handed another's.
      const account = tokenName(record.service, record.account);
      const name = [
        account,
        service.auth.token_endpoint,
        createHash("sha256").update(Redacted.value(clientSecret)).digest("hex"),
      ].join("|");
      return Effect.gen(function* freshMachineToken() {
        const at = yield* Clock.currentTimeMillis;
        const known = machines.get(name);
        const stale =
          fresh ||
          known === undefined ||
          known.until <= at ||
          (rejected !== undefined &&
            Redacted.value(rejected) === Redacted.value(known.token));
        if (!stale) {
          return known.token;
        }
        const cool = fresh
          ? undefined
          : coolingReason(machineName(record), at, false);
        if (cool !== undefined) {
          return yield* oauthUnavailable(cool);
        }
        const tokens = yield* oauth
          .machine({ clientId, clientSecret, service })
          .pipe(
            Effect.tapError((failure) =>
              // Set before the next caller has its turn: it must not ask once more.
              Effect.sync(() => {
                if (
                  !fresh &&
                  failure._tag === "OAuthUnavailable" &&
                  failure.refusal === "bare_403"
                ) {
                  cooling.set(machineName(record), {
                    reason: notRenewed(service),
                    until: at + SECOND_NO_MS,
                    wait: SECOND_NO_MS,
                  });
                }
              })
            )
          );
        cooling.delete(machineName(record));
        if (!fresh) {
          // Two refusals with a token between them are not two in a row.
          yield* noteRenewal(record, (current) =>
            sameKey(current, record) && ofRenewal(current)
              ? renewalStands(current)
              : current
          );
        }
        const { renew_ahead_seconds: ahead } = yield* settings.get;
        // A token whose end the service did not give is asked for again after an hour, an end
        // connect keeps to itself and never hands out as the token's.
        const lasts = Option.getOrElse(
          tokens.expiresIn,
          () => UNSTATED_SECONDS
        );
        for (const kept of machines.keys()) {
          if (kept.startsWith(`${account}|`)) {
            machines.delete(kept);
          }
        }
        machines.set(name, {
          ends: Option.isSome(tokens.expiresIn)
            ? at + tokens.expiresIn.value * 1000
            : undefined,
          token: tokens.accessToken,
          // Renewed ahead of time, but a token shorter than that margin is still kept a while.
          until: at + (lasts - Math.min(ahead, lasts / 2)) * 1000,
        });
        return tokens.accessToken;
      }).pipe(Semaphore.withPermits(lockOf(`machine:${name}`), 1));
    };

    /**
     * New tokens for a refresh token: from the OAuth server, from Amazon for a registered
     * device, or from Identity Center with the client registered for this sign-in, while its
     * secret lasts.
     */
    const refreshed = Effect.fnUntraced(function* refreshed(
      service: SignedInService,
      record: AccountRecord,
      grant: Grant,
      clientId: string,
      refreshToken: Redacted.Redacted
    ) {
      const clientRef = record.client_ref;
      // A code's token is the whole sign-in: nothing renews it, so this is never asked of one.
      if (isPin(service)) {
        return yield* oauthRejected(
          codeOf("no_renewal"),
          say("credentials.code-not-renewed")
        );
      }
      if (isAmazon(service)) {
        return yield* amazon.refresh({
          domain: amazonDomain(service),
          profile: profileOf(service),
          refreshToken,
        });
      }
      if (!isCenter(service)) {
        return yield* oauth.refresh({
          clientId,
          clientRef,
          refreshToken,
          service,
        });
      }
      const at = yield* Clock.currentTimeMillis;
      if (
        grant.client_secret === undefined ||
        record.region === undefined ||
        (grant.client_expires_at ?? 0) <= at
      ) {
        return yield* oauthRejected(
          codeOf("client_expired"),
          say("credentials.aws-client-ran-out")
        );
      }
      return yield* center.refresh({
        clientId,
        clientSecret: Redacted.make(grant.client_secret),
        refreshToken,
        region: record.region,
      });
    });

    // Older accounts identify their client by id and sign-in address. Keep its ref on renewal.
    const renewalClient = Effect.fnUntraced(function* renewalClient(
      service: SignedInService,
      record: AccountRecord
    ) {
      if (service.auth.type !== "oauth2") {
        return clientBinding(undefined);
      }
      const bound = boundClient(
        yield* clientsOf(record.service),
        record,
        signedInAt(service)
      );
      if (bound._tag === "missing") {
        return yield* Effect.fail(
          say("credentials.client-gone", { suite: suiteNameOf(service) })
        );
      }
      return clientBinding(
        bound._tag === "client" ? bound.client.client_ref : undefined
      );
    });

    // Runs under the account's lock.
    const renew = Effect.fn("credentials.renew")(function* renew(
      service: SignedInService,
      record: AccountRecord,
      rejected: Redacted.Redacted | undefined,
      assumed?: AccountRecord,
      exact?: boolean
    ) {
      const name = tokenName(record.service, record.account);
      const fail = Effect.fnUntraced(function* fail(
        reason: Said,
        detail?: Said
      ) {
        remembered.delete(name);
        // A trial says nothing about the account: its record is someone else's to change.
        const url =
          assumed === undefined
            ? yield* needsSignIn(
                record,
                service.name,
                reason,
                detail,
                (current) => mayWrite(current, record, exact)
              )
            : yield* linkOf(record);
        return yield* signInRequired({
          account: record.account,
          reason,
          service: record.service,
          sign_in_url: url,
        });
      });
      const serviceName = nameOf(service);
      const suite = suiteNameOf(service);

      // While this call waited its turn the account may have been found dead, or removed.
      const current =
        assumed === undefined
          ? yield* storedAccount(record)
          : Option.some(assumed);
      if (Option.isNone(current)) {
        return yield* fail(say("credentials.removed"));
      }
      if (current.value.status === "needs_sign_in") {
        return yield* yield* waiting(current.value);
      }
      if (!(yield* turnedOn(service, current.value))) {
        return yield* fail(
          say("credentials.sign-in-moved", { service: serviceName }),
          say("credentials.sign-in-moved-detail")
        );
      }
      // A refresh token goes back only to where it came from: never to a token endpoint a
      // service was registered with later.
      const where = current.value.signed_in_at;
      if (where !== undefined && where !== signedInAt(service)) {
        return yield* fail(
          say("credentials.issuer-moved", { suite }),
          say("credentials.issuer-moved-detail")
        );
      }
      // An Amazon device's client is the hex of its serial and type, which only its grant keeps
      // (amazon-identity.ts): it is read from there, below.
      const amazonDevice = isAmazon(service);
      if (current.value.client_id === undefined && !amazonDevice) {
        return yield* fail(say("credentials.nothing-to-renew"));
      }

      // A grant the store would not take is the newest there is, and is offered to it again.
      // Otherwise the store decides: what is remembered counts only while it belongs to the
      // refresh token the store holds, where it may be a newer access token that was never
      // written. A different refresh token in the store is someone else's newer sign-in.
      const pending = unsaved.get(name);
      if (pending !== undefined) {
        yield* persist(name, pending, exact);
      }
      const known = remembered.get(name);
      const grant =
        pending === undefined
          ? (yield* readStored(name).pipe(
              // The store's backend away (secrets restarted while 1Password is down): renew from
              // the grant held here, which the write then checks against what was last stored.
              Effect.catchTag("TokenStoreFailed", (failure) =>
                known === undefined || deniedRead(failure)
                  ? Effect.fail(failure)
                  : Effect.succeed(
                      Option.some(Redacted.make(encodeGrant(known)))
                    )
              ),
              Effect.mapError(unavailable(service.id))
            )).pipe(
              Option.flatMap((value) => decodeGrant(Redacted.value(value))),
              Option.map((stored) =>
                known?.refresh_token !== undefined &&
                known.refresh_token === stored.refresh_token
                  ? known
                  : stored
              )
            )
          : Option.some(pending);
      // A grant written for another account under the name is not this one's, nor is a pending
      // one, a sign-in still finishing or refused, enough for a trial to make an account from.
      if (!renewable(grant, current.value, assumed !== undefined)) {
        return yield* fail(say("credentials.no-sign-in"));
      }
      // Against the account asked for, not the one stored now: its name may have gone to another
      // while this call waited its turn.
      yield* provenIfExact(exact, grant.value, record);
      const clientId = amazonDevice
        ? (grant.value.client_id ?? current.value.client_id)
        : current.value.client_id;
      if (clientId === undefined) {
        return yield* fail(say("credentials.nothing-to-renew"));
      }
      // Someone renewed it while this call waited for its turn, or the store was edited.
      const works = yield* usable(grant.value, rejected);
      // Also in the minutes before its end, when it is renewed ahead of it.
      const lasts = yield* usable(grant.value, rejected, 0);
      if (works && !(yield* rested(grant.value, current.value))) {
        remembered.set(name, grant.value);
        return Redacted.make(grant.value.access_token);
      }
      // A renewal made only because the refresh token rested may fail without harm: the access token
      // still works, so the caller gets that one. A refusal says when the sign-in really stops:
      // with that access token.
      const stillWorks = Effect.fnUntraced(function* stillWorks(
        why: string,
        refused: boolean
      ) {
        yield* Effect.logWarning(
          `the ${record.service} sign-in${named(record, exact)} was not renewed early: ${why}`
        );
        if (refused) {
          // The end said is this token's, so it is kept through a restart.
          if (!(yield* keepRefused(name, grant.value))) {
            // The store holds a newer sign-in: the next call takes that one.
            remembered.delete(name);
            return;
          }
          const refusedAt = yield* Clock.currentTimeMillis;
          yield* noteRenewal(record, (account) =>
            mayWrite(account, record, exact) && account.status === "connected"
              ? {
                  ...Struct.omit(account, ["expires_at"]),
                  ...expiry(grant.value),
                  renewal_refused_at: new Date(refusedAt).toISOString(),
                }
              : account
          );
        }
        remembered.set(name, grant.value);
      });
      const { refresh_token: refreshToken } = grant.value;
      if (refreshToken === undefined) {
        return yield* fail(
          say("credentials.no-refresh-token", { service: serviceName })
        );
      }

      const checking = yield* CheckingAccount;
      const { renew_again_seconds: wait } = yield* settings.get;
      const coolingFor = coolingReason(
        name,
        yield* Clock.currentTimeMillis,
        retriesStore(checking, record)
      );
      if (coolingFor !== undefined) {
        if (lasts) {
          return Redacted.make(grant.value.access_token);
        }
        return yield* serviceUnavailable(service.id, coolingFor);
      }

      /**
       * Notes that the app has no client secret to renew with: until the token before ends, at
       * `ends`, or once it has. Nobody was asked, so the next try costs nothing and may have it.
       */
      const noAppSecret = Effect.fnUntraced(function* noAppSecret(
        why: Said,
        ends: number | undefined
      ) {
        if (assumed !== undefined) {
          return;
        }
        const said = sayingOf(why);
        const at = yield* Clock.currentTimeMillis;
        const member = yield* provedAtMember(service, record);
        const over = said.id === APP_SECRET_GONE;
        const next = over ? at + RED_AGAIN_MS : ends;
        yield* noteRenewal(record, (stored) => {
          if (
            !mayWrite(stored, record, exact) ||
            stored.status !== "connected" ||
            // Said already: only a check sets when it is looked at next.
            (!checking && stored.last_error?.id === said.id) ||
            // What the service said of the account itself stands while a token is left.
            (!over && (isRed(stored) || stored.first_no !== undefined))
          ) {
            return stored;
          }
          const noted = {
            ...Struct.omit(stored, ["check_retry"]),
            ...proofKept(stored, member),
            last_error: said,
          };
          // One that lasts longer is checked on the schedule before.
          return next === undefined || next - at > LONGEST_WAIT_MS
            ? noted
            : {
                ...noted,
                check_retry: { attempts: 1, early: true, next, store: false },
              };
        });
      });

      /** What a renewal that failed leaves while the token before still works: nothing against the account. */
      const heldBack = Effect.fnUntraced(function* heldBack(
        failure: OAuthRejected | OAuthUnavailable
      ) {
        if (failure._tag === "OAuthRejected") {
          return;
        }
        const reason = fromSaid(failure);
        const ends = grant.value.expires_at;
        if (lacksAppSecret(sayingOf(reason))) {
          yield* noAppSecret(reason, ends);
        } else if (!works) {
          // Asked again no sooner than after any other refusal, but at the latest once it ended.
          const at = yield* Clock.currentTimeMillis;
          const pause = Math.min(
            failure.refusal === "bare_403" ? SECOND_NO_MS : wait * 1000,
            ends === undefined ? SECOND_NO_MS : ends - at
          );
          cooling.set(name, { reason, until: at + pause, wait: pause });
        }
      });

      const ended = (code: Code, reason: Said) =>
        fail(
          isAmazon(service)
            ? say("credentials.amazon-device-gone", { service: serviceName })
            : say("credentials.no-longer-accepted", { service: serviceName }),
          say("credentials.coded", { code, reason })
        );

      // From the request to the save nothing may cut in: once the service has replaced the
      // refresh token, a caller that gives up must not take the new one with it.
      const next = yield* Effect.gen(function* rotate() {
        // Renewed with the client it signed in with, or not at all: never with another one.
        const client = yield* renewalClient(service, current.value).pipe(
          Effect.map(Option.some),
          Effect.catch((error) =>
            works
              ? stillWorks(error.text, true).pipe(
                  Effect.as(Option.none<ReturnType<typeof clientBinding>>())
                )
              : fail(error, say("credentials.client-gone-detail"))
          )
        );
        if (Option.isNone(client)) {
          return grant.value;
        }
        const binding = client.value;
        const answer = yield* refreshed(
          service,
          { ...current.value, ...binding },
          grant.value,
          clientId,
          Redacted.make(refreshToken)
        ).pipe(
          // An answer that got lost may have spent the refresh token. Asking again at once is
          // the only moment a rotating service still answers a spent one.
          Effect.retry({
            times: 1,
            while: (failure) =>
              failure._tag === "OAuthUnavailable" &&
              failure.refusal === undefined,
          }),
          Effect.map(Option.some<Tokens>),
          // Nor does one that got no answer, or none that ends it, in the last minutes of a token.
          Effect.catchIf(
            (failure) =>
              works || (lasts && failure._tag === "OAuthUnavailable"),
            (failure) =>
              heldBack(failure).pipe(
                Effect.andThen(
                  stillWorks(failure.reason, failure._tag === "OAuthRejected")
                ),
                Effect.as(Option.none<Tokens>())
              )
          ),
          // A refusal that lasts asks the person, and is never asked again by itself: for an
          // Amazon device, the device was removed at Amazon or its sign-in ended there.
          // Both are connect's own failures (oauth.ts, amazon.ts, identity-center.ts or above),
          // their codes known ones or `unknown` (codeOf), their reasons in connect's words.
          Effect.catchTag("OAuthRejected", (failure) =>
            ended(codeOf(failure.code), fromSaid(failure))
          ),
          Effect.catchTag("OAuthUnavailable", (failure) =>
            Effect.gen(function* coolDown() {
              if (failure.refusal !== undefined && assumed === undefined) {
                const told = yield* renewalNo(service, record, {
                  mayKeep: (account) => mayWrite(account, record, exact),
                  name,
                  reason: fromSaid(failure),
                  refusal: failure.refusal,
                });
                return yield* serviceUnavailable(service.id, told);
              }
              if (lacksAppSecret(sayingOf(fromSaid(failure)))) {
                const gone = say(APP_SECRET_GONE, {
                  suite: suiteNameOf(service),
                });
                yield* noAppSecret(gone, undefined);
                return yield* serviceUnavailable(service.id, gone);
              }
              const reason = fromSaid(failure);
              const failedAt = yield* Clock.currentTimeMillis;
              cooling.set(name, {
                reason,
                until: failedAt + wait * 1000,
                wait: wait * 1000,
              });
              if (!checking && assumed === undefined) {
                const member = yield* provedAtMember(service, record);
                yield* noteRenewal(record, (stored) => {
                  // What the service said of the account itself outlasts a renewal it missed, and so
                  // does the second look at a first no.
                  if (
                    !mayWrite(stored, record, exact) ||
                    stored.status !== "connected" ||
                    isRed(stored) ||
                    stored.first_no !== undefined
                  ) {
                    return stored;
                  }
                  const said = sayingOf(reason);
                  const account = { ...stored, ...proofKept(stored, member) };
                  const retry = missedCheck(account, said, failedAt, "timer");
                  if (retry !== undefined) {
                    return {
                      ...account,
                      check_retry: account.check_retry ?? retry,
                    };
                  }
                  return {
                    ...Struct.omit(account, ["check_retry"]),
                    last_error: said,
                  };
                });
              }
              return yield* serviceUnavailable(service.id, reason);
            })
          )
        );
        if (Option.isNone(answer)) {
          return grant.value;
        }
        const tokens = answer.value;
        // ID tokens can be omitted on renewal. Withings must confirm the same user each time.
        if (
          (service.identity?.from === "withings" ||
            tokens.identity !== undefined) &&
          tokens.identity?.id !== current.value.identity.id
        ) {
          return yield* fail(
            service.identity?.from === "withings"
              ? say("credentials.stopped-working")
              : say("credentials.invalid-id-token")
          );
        }
        const renewedAt = yield* Clock.currentTimeMillis;
        // The account only lists requested scopes. Review needs the entire grant, even after restart.
        const changedScopes = renewedReview(grant.value, tokens);
        const asked = (yield* membersOf(suiteOf(service))).flatMap(askedBy);
        const renewed = {
          ...grantOf(tokens, clientId, renewedAt, asked, {
            refreshToken,
            rotates: rotates(service),
            scopes: grant.value.scopes,
          }),
          ...extrasOf(grant.value, changedScopes),
        };
        // Save a changed grant even if the same refresh token can still renew it.
        const replaced = renewed.refresh_token !== refreshToken;
        if (replaced || changedScopes !== undefined) {
          yield* persist(name, renewed, exact);
        }
        cooling.delete(name);
        remembered.set(name, renewed);
        yield* Effect.logInfo(
          `renewed the ${record.service} sign-in${named(record, exact)}; refresh token ${replaced ? "replaced" : "kept"}`
        );
        const renewedRecord = (account: AccountRecord) => ({
          // A new token takes back that renewing failed, never that the service refused the account.
          ...Struct.omit(renewalStands(account), [
            "refresh_ends_at",
            "refresh_rolls",
            "renewal_refused_at",
          ]),
          ...expiry(renewed),
          ...refreshEnd(account, renewed.refresh_ends_at, !replaced),
          identity:
            tokens.identity?.id === account.identity.id
              ? tokens.identity
              : account.identity,
          ...clientBinding(
            account.client_ref ??
              (account.client_id === clientId ? binding.client_ref : undefined)
          ),
          // An account from before this was kept is bound from its first renewal on.
          ...(account.signed_in_at === undefined ? signInBinding(service) : {}),
          renewed_at: new Date(renewedAt).toISOString(),
        });
        yield* noteRenewal(record, (account) =>
          mayWrite(account, record, exact) ? renewedRecord(account) : account
        );
        return renewed;
      }).pipe(Effect.uninterruptible);
      return Redacted.make(next.access_token);
    });

    /**
     * Change the grant one write of a sign-in made, and only that one: `change` answers the grant
     * it becomes, or none to take it back (DISCARDED). `replaced` when another write is there now,
     * `gone` when nothing is. A copy held in memory changes with it, so none comes back.
     */
    const settle = (
      written: Written,
      change: (grant: Grant) => Grant | undefined
    ) => {
      const name = tokenName(written.service, written.account);
      const ours = (grant: Grant | undefined) =>
        grant !== undefined && grant.generation === written.generation;
      const inMemory = () => {
        for (const kept of [remembered, unsaved]) {
          const held = kept.get(name);
          if (held !== undefined && ours(held)) {
            const next = change(held);
            if (next === undefined) {
              kept.delete(name);
            } else {
              kept.set(name, next);
            }
          }
        }
      };
      const once = Effect.gen(function* settleOnce() {
        const stored = yield* readStored(name);
        if (Option.isNone(stored)) {
          return "gone" as const;
        }
        const grant = Option.getOrUndefined(
          decodeGrant(Redacted.value(stored.value))
        );
        if (grant === undefined || !ours(grant)) {
          return "replaced" as const;
        }
        const next = change(grant);
        const value = Redacted.make(
          next === undefined ? DISCARDED : encodeGrant(next)
        );
        if (!(yield* store.write(name, value, stored))) {
          return "raced" as const;
        }
        lastStored.set(name, value);
        if (next === undefined) {
          cooling.delete(name);
        }
        return "settled" as const;
      });
      return Effect.gen(function* settleWrite() {
        inMemory();
        // A write that came between the read and the swap is read again: it may be a renewal of
        // the same write's tokens, which is still that write's.
        for (let tries = 0; tries < SETTLE_TRIES; tries += 1) {
          const outcome = yield* once;
          if (outcome !== "raced") {
            return outcome;
          }
        }
        // Lost to other writes every time: whose grant is there is not known, so it is not said.
        return yield* tokenStoreFailed(
          "save a sign-in",
          say("token-store.no-answer")
        );
      }).pipe(
        Effect.mapError(unavailable(written.service)),
        Semaphore.withPermits(lockOf(name), 1)
      );
    };

    /**
     * Take back the grant under `name` when it is the account's (written for its id, or from before
     * grants named theirs), by compare-and-set to DISCARDED: a sign-in under the name since keeps
     * its own. Runs under the name's lock.
     */
    const forgetOwn = (name: string, accountId: string) => {
      const mine = (grant: Grant | undefined) =>
        grant === undefined ||
        grant.account_id === undefined ||
        grant.account_id === accountId;
      return Effect.gen(function* forgetOwnGrant() {
        for (const kept of [remembered, unsaved]) {
          if (mine(kept.get(name))) {
            kept.delete(name);
          }
        }
        cooling.delete(name);
        for (let tries = 0; tries < SETTLE_TRIES; tries += 1) {
          const stored = yield* readStored(name);
          if (Option.isNone(stored)) {
            return;
          }
          const grant = Option.getOrUndefined(
            decodeGrant(Redacted.value(stored.value))
          );
          // Nothing of a grant, or another account's: nothing to take back.
          if (grant === undefined || !mine(grant)) {
            return;
          }
          const value = Redacted.make(DISCARDED);
          if (yield* store.write(name, value, stored)) {
            lastStored.set(name, value);
            return;
          }
        }
      });
    };

    /** The pending grant stored under `name`, if it is a sign-in's and pending. */
    const pendingAt = (name: string) =>
      Effect.gen(function* pendingGrantAt() {
        const owner = accountOf(name);
        if (owner === undefined) {
          return Option.none<{
            readonly written: Written;
            readonly accountId: string | undefined;
            readonly writtenAt: number | undefined;
          }>();
        }
        const grant = (yield* store.read(name)).pipe(
          Option.flatMap((value) => decodeGrant(Redacted.value(value))),
          Option.getOrUndefined
        );
        return grant?.pending === true && grant.generation !== undefined
          ? Option.some({
              accountId: grant.account_id,
              written: { ...owner, generation: grant.generation },
              writtenAt: grant.written_at,
            })
          : Option.none();
      });

    return Credentials.of({
      machineHeld: (record, token) =>
        Effect.sync(() => {
          const prefix = `${tokenName(record.service, record.account)}|`;
          for (const [name, held] of machines) {
            if (
              name.startsWith(prefix) &&
              Redacted.value(held.token) === Redacted.value(token)
            ) {
              return Option.some(
                held.ends === undefined ? {} : { ends: held.ends }
              );
            }
          }
          return Option.none<{ readonly ends?: number }>();
        }),
      machineTokenOf: (record) =>
        Effect.sync(() => {
          const prefix = `${tokenName(record.service, record.account)}|`;
          return [...machines].find(([name]) => name.startsWith(prefix))?.[1]
            .token;
        }),
      broken: (service, record, reason, detail, exact) =>
        needsSignIn(
          record,
          service.name,
          reason,
          detail,
          (current) =>
            sameKey(current, record) && mayWrite(current, record, exact)
        ).pipe(
          Semaphore.withPermits(
            lockOf(tokenName(record.service, record.account)),
            1
          )
        ),
      forget: (service, account, accountId) => {
        const name = tokenName(service, account);
        if (accountId !== undefined) {
          return forgetOwn(name, accountId).pipe(
            Effect.mapError(unavailable(service)),
            Semaphore.withPermits(lockOf(name), 1)
          );
        }
        return Effect.suspend(() => {
          remembered.delete(name);
          unsaved.delete(name);
          lastStored.delete(name);
          cooling.delete(name);
          return store.remove(name);
        }).pipe(
          Effect.mapError(unavailable(service)),
          Semaphore.withPermits(lockOf(name), 1)
        );
      },
      move: (service, from, to) => {
        const [old, name] = [tokenName(service, from), tokenName(service, to)];
        return Effect.gen(function* move() {
          const stored = yield* store.read(old);
          const grant =
            unsaved.get(old) ??
            remembered.get(old) ??
            stored.pipe(
              Option.flatMap((value) => decodeGrant(Redacted.value(value))),
              Option.getOrUndefined
            );
          // A sign-in of the account is still finishing: its grant is not the account's yet, and
          // goes back to it alone (keep-renewal.ts), never along to another name.
          if (grant?.pending === true) {
            return yield* serviceUnavailable(
              service,
              say("credentials.sign-in-finishing")
            );
          }
          if (grant !== undefined) {
            // Written under the new name before the old one goes: never in neither place.
            const value = Redacted.make(encodeGrant(grant));
            const written = yield* store.write(
              name,
              value,
              yield* store.read(name)
            );
            if (!written) {
              return yield* serviceUnavailable(
                service,
                say("credentials.not-saved-renamed")
              );
            }
            remembered.set(name, grant);
            lastStored.set(name, value);
          }
          yield* store.remove(old);
          cooling.delete(old);
          remembered.delete(old);
          lastStored.delete(old);
          return unsaved.delete(old);
        }).pipe(
          Effect.catchTag("TokenStoreFailed", (failure) =>
            Effect.fail(unavailable(service)(failure))
          ),
          Effect.asVoid,
          // Always in the same order, so two renames between the same names cannot wait on
          // each other.
          Semaphore.withPermits(lockOf(old < name ? old : name), 1),
          Semaphore.withPermits(lockOf(old < name ? name : old), 1)
        );
      },
      device: (service, account) => {
        const name = tokenName(service, account);
        const kept = unsaved.get(name) ?? remembered.get(name);
        if (kept !== undefined) {
          return Effect.succeed(Option.fromUndefinedOr(kept.device));
        }
        return store
          .read(name)
          .pipe(
            Effect.map(
              Option.flatMap((value) =>
                decodeGrant(Redacted.value(value)).pipe(
                  Option.flatMap((grant) =>
                    Option.fromUndefinedOr(grant.device)
                  )
                )
              )
            ),
            Effect.mapError(unavailable(service))
          );
      },
      holds: Effect.fnUntraced(function* holds(service, record, credential) {
        if (!signsIn(service)) {
          const kept = yield* key(service, record, undefined, true);
          return Redacted.value(kept) === Redacted.value(credential);
        }
        const name = tokenName(record.service, record.account);
        const latest =
          unsaved.get(name) ??
          remembered.get(name) ??
          Option.getOrUndefined(
            (yield* store
              .read(name)
              .pipe(Effect.mapError(unavailable(record.service)))).pipe(
              Option.flatMap((value) => decodeGrant(Redacted.value(value)))
            )
          );
        return latest?.access_token === Redacted.value(credential);
      }),
      reviewScopes: (record) => {
        const name = tokenName(record.service, record.account);
        const latest = unsaved.get(name) ?? remembered.get(name);
        if (latest !== undefined) {
          return Effect.succeed(scopesToShow(latest, record));
        }
        return store
          .read(name)
          .pipe(
            Effect.map(
              Option.flatMap((value) =>
                decodeGrant(Redacted.value(value)).pipe(
                  Option.flatMap((grant) => scopesToShow(grant, record))
                )
              )
            ),
            Effect.mapError(unavailable(record.service))
          );
      },
      stored: (service, account) =>
        store.read(tokenName(service, account)).pipe(
          Effect.map(
            Option.flatMap((value) =>
              decodeGrant(Redacted.value(value)).pipe(
                Option.map((grant) => ({
                  accountId: grant.account_id,
                  clientId: grant.client_id,
                  generation: grant.generation,
                  pending: grant.pending === true,
                  scopes: grant.scopes,
                }))
              )
            )
          ),
          Effect.mapError(unavailable(service))
        ),
      save: (service, account, clientId, tokens, keeps, signIn) => {
        const name = tokenName(service, account);
        return Effect.gen(function* save() {
          // A grant another account's sign-in wrote under the name is never written over while
          // it may stand: its account was there when this one checked, its account is there now,
          // or its sign-in may still be finishing (pending, written less than five minutes ago).
          // Only one left by an account removed since, or left pending by a sign-in for longer,
          // is replaced.
          const held =
            unsaved.get(name) ??
            (yield* store
              .read(name)
              .pipe(
                Effect.map(
                  Option.flatMap((value) => decodeGrant(Redacted.value(value)))
                ),
                Effect.map(Option.getOrUndefined),
                Effect.mapError(unavailable(service))
              ));
          const now = yield* Clock.currentTimeMillis;
          // Read the current account under the same lock when deciding who owns a grant.
          const there = () =>
            storedAccount({ account, service }).pipe(
              Effect.map(Option.getOrUndefined)
            );
          // A pending one is its sign-in's while that may still finish, and its account's once
          // that account is saved with it.
          if (
            held?.account_id !== undefined &&
            held.account_id !== signIn.accountId &&
            (held.pending === true
              ? !leftPending(held, now) ||
                (yield* there())?.account_id === held.account_id
              : signIn.existed === true || (yield* there()) !== undefined)
          ) {
            return { expiry: {}, written: undefined };
          }
          // Some providers send a refresh token only at first consent. Reuse only the
          // grant checked above, and only if the account still owns that exact binding.
          const previous = yield* Effect.gen(function* previousRefresh() {
            if (
              !keeps ||
              Option.isSome(tokens.refreshToken) ||
              held?.refresh_token === undefined ||
              held.client_id !== clientId
            ) {
              return;
            }
            // A grant from before account IDs belongs here only if the account existed.
            const ours =
              held.account_id === undefined
                ? signIn.existed === true
                : held.account_id === signIn.accountId;
            if (
              !ours ||
              (signIn.oauth !== undefined &&
                !sameOAuthGrant(signIn.oauth, yield* there(), held))
            ) {
              return;
            }
            return { refreshToken: held.refresh_token, rotates: false };
          });
          // Every caller cuts what was granted to what it asked first (sign-in.ts, importer.ts,
          // with askedOnly); the rest say no scopes. So what it hands over is what was asked.
          const at = yield* Clock.currentTimeMillis;
          const plain = grantOf(
            tokens,
            clientId,
            at,
            Option.getOrElse(tokens.scopes, () => []),
            previous
          );
          const written: Written = {
            account,
            generation: randomUUID(),
            service,
          };
          // Pending until its account is saved: the sign-in accepts it then, or takes it back.
          const grant: Grant = {
            ...plain,
            ...signIn.extras,
            account_id: signIn.accountId,
            generation: written.generation,
            pending: true,
            written_at: at,
          };
          // A renewal the store has not taken yet outlives a sign-in that cannot be saved.
          const prior = unsaved.get(name);
          yield* persist(name, grant);
          // A new sign-in the store will not take is not a sign-in: the person is told.
          if (unsaved.delete(name)) {
            if (prior !== undefined) {
              unsaved.set(name, prior);
            }
            return yield* serviceUnavailable(
              service,
              say("credentials.not-saved")
            );
          }
          cooling.delete(name);
          remembered.set(name, grant);
          return {
            expiry: {
              ...expiry(grant),
              ...refreshEnd({}, grant.refresh_ends_at, false),
            },
            written,
          };
        }).pipe(Semaphore.withPermits(lockOf(name), 1));
      },
      accept: (written) =>
        settle(written, (grant) => {
          const { pending: _pending, ...accepted } = grant;
          return accepted;
        }).pipe(Effect.map((outcome) => outcome === "settled")),
      discard: (written) =>
        settle(written, takenBack).pipe(
          Effect.map((outcome) =>
            outcome === "settled" ? ("discarded" as const) : outcome
          )
        ),
      pendingGrants: store.readersUnder("connect.").pipe(
        Effect.flatMap((names) =>
          Effect.forEach(
            names,
            ({ name }) =>
              pendingAt(name).pipe(
                // One that cannot be read waits for the next sweep; the rest are settled.
                Effect.tapError(() =>
                  Effect.logWarning(`${name}: not read for the sweep`)
                ),
                Effect.orElseSucceed(() => Option.none())
              ),
            {
              concurrency: 4,
            }
          )
        ),
        Effect.map((found) => found.flatMap((each) => Option.toArray(each))),
        Effect.mapError(unavailable("connect"))
      ),
      trial: (service, record, fresh) =>
        signsIn(service)
          ? renew(service, record, undefined, record).pipe(
              Semaphore.withPermits(
                lockOf(tokenName(record.service, record.account)),
                1
              )
            )
          : key(service, record, undefined, true, fresh),
      token: Effect.fnUntraced(function* token(
        service,
        record,
        rejected,
        exact?: boolean
      ) {
        const name = tokenName(record.service, record.account);
        // The account as stored now, not the copy the caller read: one removed, or marked to
        // sign in again since (its suite's sign-in replaced), hands out nothing, a key or a token
        // held in memory included.
        const stored = yield* storedAccount(record);
        if (Option.isNone(stored)) {
          return yield* signInRequired({
            account: record.account,
            reason: say("credentials.removed"),
            service: record.service,
            sign_in_url: yield* linkOf(record),
          });
        }
        if (exact === true && !stillThatAccount(stored.value, record)) {
          return yield* notThatAccount(record);
        }
        // Already waiting for a person: asking the service again changes nothing.
        if (stored.value.status === "needs_sign_in") {
          return yield* yield* waiting(stored.value);
        }
        // The account's address is judged again at every use, by today's rules and where connect
        // is today: a device of connect's tailnet named with a port stops being one when connect
        // moves, and no address may be connect's own. The account is left as it is.
        const refusal = siteRefusal(service, record.site, yield* ownPlace);
        if (refusal !== undefined) {
          return yield* signInRequired({
            account: record.account,
            reason: refusal,
            service: record.service,
            sign_in_url: yield* linkOf(record),
          });
        }
        if (!signsIn(service)) {
          return yield* key(service, record, rejected, false);
        }
        const known = unsaved.has(name) ? undefined : remembered.get(name);
        const works =
          known !== undefined &&
          (exact === true ? provenGrant : ownGrant)(known, record) &&
          (yield* turnedOn(service, record)) &&
          (yield* usable(known, rejected));
        if (works && !(yield* rested(known, record))) {
          return Redacted.make(known.access_token);
        }
        return yield* renew(service, record, rejected, undefined, exact).pipe(
          Semaphore.withPermits(lockOf(name), 1),
          // Renewing early could not even start (the store is away): what is held still works.
          Effect.catchIf(
            (failure) =>
              works &&
              failure._tag === "ServiceUnavailable" &&
              remembered.get(name) === known,
            () => Effect.succeed(Redacted.make(known?.access_token ?? ""))
          )
        );
      }),
    });
  })
);

/**
 * What an account's grant keeps of its device, read from the token store itself every time, as
 * accounts.ts reads it before it moves the customer id and the device out of a record. A grant
 * this process remembers, or renewed and has not written yet, is not the store's: a record
 * rewritten on it could hold the last copy of the facts once this process stops.
 */
const deviceGrants = Layer.effect(
  DeviceGrants,
  Effect.gen(function* deviceGrants() {
    const store = yield* TokenStore;
    return DeviceGrants.of({
      durable: (service, account) =>
        store
          .read(tokenName(service, account))
          .pipe(
            Effect.map(
              Option.flatMap((value) =>
                decodeGrant(Redacted.value(value)).pipe(
                  Option.map((grant): DurableDevice =>
                    Struct.pick(grant, ["client_id", "device"])
                  )
                )
              )
            ),
            Effect.mapError(unavailable(service))
          ),
    });
  })
);

/** Connect's credentials, and the device facts read from them. */
export const credentialsLive: Layer.Layer<
  Credentials | DeviceGrants,
  never,
  OAuth | TokenStore | IdentityCenter | Amazon
> = deviceGrants.pipe(Layer.provideMerge(credentialsOnly));
