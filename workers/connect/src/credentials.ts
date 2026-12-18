// An account's sign-in as it is stored, and the one place it is renewed. A token that is about to
// run out, or that the service just refused, is traded for a new one here, one renewal at a time
// per account. A service that replaces the refresh token at every renewal will not give a lost
// one again, so once a renewal has been asked for, its result is never dropped.
import { createHash } from "node:crypto";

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

import {
  linkOf,
  needsSignIn,
  signedInAt,
  signInBinding,
  onOf,
  originOf,
  publicUrl,
  signInUrl,
  membersOf,
  storedAccount,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { DeviceGrants } from "./amazon-identity.ts";
import type { DeviceFacts, DurableDevice } from "./amazon-identity.ts";
import { Amazon, profileOf } from "./amazon.ts";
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
import {
  fromSaid,
  oauthRejected,
  signInRequired,
  unavailable as serviceUnavailable,
} from "./failures.ts";
import {
  decodeGrant,
  encodeGrant,
  expiry,
  extrasOf,
  grantOf,
} from "./grant.ts";
import type { Grant, GrantExtras } from "./grant.ts";
import { IdentityCenter } from "./identity-center.ts";
import { OAuth } from "./oauth.ts";
import type { Tokens } from "./oauth.ts";
import {
  codeOf,
  fromSaying,
  nameOf,
  say,
  sayingOf,
  suiteNameOf,
} from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { isSite, placeOf } from "./sites.ts";
import { keyName, tokenName, TokenStore } from "./token-store.ts";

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
    ? member.auth.scopes
    : [];

// The store's own message is iii's secrets worker's text, so only the fact is said.
const unavailable = (service: string) => () =>
  serviceUnavailable(service, say("credentials.store-silent"));

export interface CredentialsShape {
  /**
   * A token the service should accept for this account. `rejected` is a token the service just
   * refused: it is never handed back, so the caller gets a newer one or a failure.
   */
  readonly token: (
    service: Service,
    record: AccountRecord,
    rejected?: Redacted.Redacted
  ) => Effect.Effect<
    Redacted.Redacted,
    SignInRequired | ServiceUnavailable,
    AccountsEnv | CurrentSettings
  >;
  /**
   * A token from the stored sign-in for a record that is not, or not yet, the stored one: an
   * account that waits for a person, or one about to be made. Nothing is written about the
   * account, whatever the outcome.
   */
  readonly trial: (
    service: Service,
    record: AccountRecord
  ) => Effect.Effect<
    Redacted.Redacted,
    SignInRequired | ServiceUnavailable,
    AccountsEnv | CurrentSettings
  >;
  /** Store the tokens of a finished sign-in, replacing whatever was stored. */
  readonly save: (
    service: string,
    account: string,
    clientId: string,
    tokens: Tokens,
    /** The service keeps its refresh token: a sign-in that returns none keeps the stored one. */
    keeps: boolean,
    /**
     * Kept with the tokens: an Identity Center sign-in's client, or an Amazon device's keys and
     * facts.
     */
    extras?: GrantExtras
  ) => Effect.Effect<{ readonly expires_at?: string }, ServiceUnavailable>;
  /** The device an account's stored sign-in registered as, for an Amazon device sign-in. */
  readonly device: (
    service: string,
    account: string
  ) => Effect.Effect<Option.Option<DeviceFacts>, ServiceUnavailable>;
  /** Whether a sign-in is stored for the account, and the OAuth client it says it belongs to. */
  readonly stored: (
    service: string,
    account: string
  ) => Effect.Effect<
    Option.Option<{
      readonly clientId: string | undefined;
      readonly scopes: readonly string[] | undefined;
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
    detail?: Said
  ) => Effect.Effect<string, never, AccountsEnv>;
  readonly forget: (
    service: string,
    account: string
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
    const persist = (name: string, grant: Grant) =>
      Effect.gen(function* persistGrant() {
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
            `a renewed sign-in (${name}) is held in memory: the token store kept changing`
          );
        }
      }).pipe(
        Effect.retry({
          schedule: Schedule.exponential("200 millis"),
          times: 2,
        }),
        Effect.catchTag("TokenStoreFailed", () =>
          Effect.logError(
            `a renewed sign-in (${name}) is held in memory: the token store refused it`
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                unsaved.set(name, grant);
              })
            )
          )
        )
      );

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
    const cooling = new Map<string, { until: number; reason: Said }>();

    // The store reports every change; what is remembered for that name is no longer trusted.
    yield* store.changes.pipe(
      Stream.runForEach((name) =>
        Effect.sync(() => {
          remembered.delete(name);
        })
      ),
      Effect.forkScoped
    );

    const usable = Effect.fnUntraced(function* usable(
      grant: Grant,
      rejected: Redacted.Redacted | undefined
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
      const { renew_ahead_seconds: ahead } = yield* settings.get;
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
        sign_in_url: linkOf(yield* publicUrl, record),
      });
    });

    /** Whether the service is turned on for the account, at the address it was turned on for. */
    const turnedOn = Effect.fnUntraced(function* turnedOn(
      service: Service,
      record: AccountRecord
    ) {
      const origin = onOf(record)[service.id];
      if (origin !== undefined) {
        return origin === originOf(service.api.base_url);
      }
      return yield* signInRequired({
        account: record.account,
        reason: say("credentials.not-turned-on", { service: nameOf(service) }),
        service: record.service,
        sign_in_url: signInUrl(yield* publicUrl, service.id, record.account),
      });
    });

    // A key the person keeps in the secret store: read at each use, so a changed key is seen.
    // A trial (`quiet`) says nothing about the account, as with a renewal.
    const key = Effect.fnUntraced(function* key(
      service: Service,
      record: AccountRecord,
      rejected: Redacted.Redacted | undefined,
      quiet: boolean
    ) {
      const fail = Effect.fnUntraced(function* fail(reason: Said) {
        const url = quiet
          ? linkOf(yield* publicUrl, record)
          : yield* needsSignIn(record, service.name, reason);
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
        return yield* fail(
          say("credentials.key-refused", { service: serviceName })
        );
      }
      const name = keyName(record.secret);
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
        if (record.user === undefined) {
          return yield* fail(say("credentials.no-client-id"));
        }
        const machine: MachineService = { ...service, auth: service.auth };
        return yield* machineToken(
          machine,
          record,
          record.user,
          value.value,
          rejected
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
            Effect.fail(serviceUnavailable(service.id, fromSaid(failure)))
          )
        );
      }
      // Basic auth sends the key with the account's user; the two are put together here.
      if (service.auth.type === "api_key" && service.auth.in === "basic") {
        return record.user === undefined
          ? yield* fail(say("credentials.no-user"))
          : Redacted.make(`${record.user}:${Redacted.value(value.value)}`);
      }
      return value.value;
    });

    // Tokens of clients that get their own, in memory only: a restart asks for a new one.
    const machines = new Map<
      string,
      { readonly token: Redacted.Redacted; readonly until: number }
    >();
    const machineToken = (
      service: MachineService,
      record: AccountRecord,
      clientId: string,
      clientSecret: Redacted.Redacted,
      rejected: Redacted.Redacted | undefined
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
          known === undefined ||
          known.until <= at ||
          (rejected !== undefined &&
            Redacted.value(rejected) === Redacted.value(known.token));
        if (!stale) {
          return known.token;
        }
        const tokens = yield* oauth.machine({
          clientId,
          clientSecret,
          service,
        });
        const { renew_ahead_seconds: ahead } = yield* settings.get;
        const lasts = Option.getOrElse(tokens.expiresIn, () => 3600);
        for (const kept of machines.keys()) {
          if (kept.startsWith(`${account}|`)) {
            machines.delete(kept);
          }
        }
        machines.set(name, {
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
        return yield* oauth.refresh({ clientId, refreshToken, service });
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

    // Runs under the account's lock.
    const renew = Effect.fn("credentials.renew")(function* renew(
      service: SignedInService,
      record: AccountRecord,
      rejected: Redacted.Redacted | undefined,
      assumed?: AccountRecord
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
            ? yield* needsSignIn(record, service.name, reason, detail)
            : linkOf(yield* publicUrl, record);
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
        yield* persist(name, pending);
      }
      const known = remembered.get(name);
      const grant =
        pending === undefined
          ? (yield* readStored(name).pipe(
              // The store's backend away (secrets restarted while 1Password is down): renew from
              // the grant held here, which the write then checks against what was last stored.
              Effect.catchTag("TokenStoreFailed", (failure) =>
                known === undefined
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
      if (Option.isNone(grant)) {
        return yield* fail(say("credentials.no-sign-in"));
      }
      const clientId = amazonDevice
        ? (grant.value.client_id ?? current.value.client_id)
        : current.value.client_id;
      if (clientId === undefined) {
        return yield* fail(say("credentials.nothing-to-renew"));
      }
      // Someone renewed it while this call waited for its turn, or the store was edited.
      if (yield* usable(grant.value, rejected)) {
        remembered.set(name, grant.value);
        return Redacted.make(grant.value.access_token);
      }
      const { refresh_token: refreshToken } = grant.value;
      if (refreshToken === undefined) {
        return yield* fail(
          say("credentials.no-refresh-token", { service: serviceName })
        );
      }

      const cool = cooling.get(name);
      const at = yield* Clock.currentTimeMillis;
      const { renew_again_seconds: wait } = yield* settings.get;
      // A wait longer than the setting means the clock moved back: it has passed.
      if (
        cool !== undefined &&
        cool.until > at &&
        cool.until - at <= wait * 1000
      ) {
        return yield* serviceUnavailable(service.id, cool.reason);
      }

      // From the request to the save nothing may cut in: once the service has replaced the
      // refresh token, a caller that gives up must not take the new one with it.
      const next = yield* Effect.gen(function* rotate() {
        const tokens = yield* refreshed(
          service,
          current.value,
          grant.value,
          clientId,
          Redacted.make(refreshToken)
        ).pipe(
          // An answer that got lost may have spent the refresh token. Asking again at once is
          // the only moment a rotating service still answers a spent one.
          Effect.retry({
            times: 1,
            while: (failure) => failure._tag === "OAuthUnavailable",
          }),
          // A refusal that lasts asks the person, and is never asked again by itself: for an
          // Amazon device, the device was removed at Amazon or its sign-in ended there.
          // Both are connect's own failures (oauth.ts, amazon.ts, identity-center.ts or above),
          // their codes known ones or `unknown` (codeOf), their reasons in connect's words.
          Effect.catchTag("OAuthRejected", (failure) =>
            fail(
              isAmazon(service)
                ? say("credentials.amazon-device-gone", {
                    service: serviceName,
                  })
                : say("credentials.no-longer-accepted", {
                    service: serviceName,
                  }),
              say("credentials.coded", {
                code: codeOf(failure.code),
                reason: fromSaid(failure),
              })
            )
          ),
          Effect.catchTag("OAuthUnavailable", (failure) =>
            Effect.gen(function* coolDown() {
              const reason = fromSaid(failure);
              cooling.set(name, {
                reason,
                until: (yield* Clock.currentTimeMillis) + wait * 1000,
              });
              yield* updateAccount(record, (account) => ({
                ...account,
                last_error: sayingOf(reason),
              }));
              return yield* serviceUnavailable(service.id, reason);
            })
          )
        );
        const renewedAt = yield* Clock.currentTimeMillis;
        // A renewal keeps only scopes some sign-in of the suite asks for, as a sign-in does: a
        // refresh answer that says more was granted is not kept, nor persisted when it rotates.
        const asked = (yield* membersOf(suiteOf(service))).flatMap(askedBy);
        const renewed = {
          ...grantOf(tokens, clientId, renewedAt, asked, {
            refreshToken,
            rotates: rotates(service),
            scopes: grant.value.scopes,
          }),
          ...extrasOf(grant.value),
        };
        // The store holds what gets a sign-in going again: the refresh token. When that did
        // not change, the new access token lives in memory only and the store is left alone, so
        // a service that keeps its refresh token costs the store no writes after sign-in.
        const replaced = renewed.refresh_token !== refreshToken;
        if (replaced) {
          yield* persist(name, renewed);
        }
        cooling.delete(name);
        remembered.set(name, renewed);
        yield* Effect.logInfo(
          `renewed the ${record.service} sign-in of ${record.account}; refresh token ${replaced ? "replaced" : "kept"}`
        );
        yield* updateAccount(record, (account) => ({
          ...Struct.omit(account, ["last_error"]),
          ...expiry(renewed),
          // An account from before this was kept is bound from its first renewal on.
          ...(account.signed_in_at === undefined ? signInBinding(service) : {}),
          renewed_at: new Date(renewedAt).toISOString(),
        }));
        return renewed;
      }).pipe(Effect.uninterruptible);
      return Redacted.make(next.access_token);
    });

    return Credentials.of({
      broken: (service, record, reason, detail) =>
        needsSignIn(record, service.name, reason, detail).pipe(
          Semaphore.withPermits(
            lockOf(tokenName(record.service, record.account)),
            1
          )
        ),
      forget: (service, account) => {
        const name = tokenName(service, account);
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
          Effect.catchTag("TokenStoreFailed", () =>
            Effect.fail(unavailable(service)())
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
      stored: (service, account) =>
        store.read(tokenName(service, account)).pipe(
          Effect.map(
            Option.flatMap((value) =>
              decodeGrant(Redacted.value(value)).pipe(
                Option.map((grant) => ({
                  clientId: grant.client_id,
                  scopes: grant.scopes,
                }))
              )
            )
          ),
          Effect.mapError(unavailable(service))
        ),
      save: (service, account, clientId, tokens, keeps, extras) => {
        const name = tokenName(service, account);
        return Effect.gen(function* save() {
          // A service that keeps its refresh token may not send it again when the same person
          // signs in once more: the one already stored for this client still stands.
          const before = keeps
            ? (unsaved.get(name) ??
              (yield* store
                .read(name)
                .pipe(
                  Effect.map(
                    Option.flatMap((value) =>
                      decodeGrant(Redacted.value(value))
                    )
                  ),
                  Effect.map(Option.getOrUndefined),
                  Effect.mapError(unavailable(service))
                )))
            : undefined;
          // Every caller cuts what was granted to what it asked first (sign-in.ts, importer.ts,
          // with askedOnly); the rest say no scopes. So what it hands over is what was asked.
          const plain = grantOf(
            tokens,
            clientId,
            yield* Clock.currentTimeMillis,
            Option.getOrElse(tokens.scopes, () => []),
            before?.client_id === clientId
              ? { refreshToken: before.refresh_token, rotates: false }
              : undefined
          );
          const grant: Grant =
            extras === undefined ? plain : { ...plain, ...extras };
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
          return expiry(grant);
        }).pipe(Semaphore.withPermits(lockOf(name), 1));
      },
      trial: (service, record) =>
        signsIn(service)
          ? renew(service, record, undefined, record).pipe(
              Semaphore.withPermits(
                lockOf(tokenName(record.service, record.account)),
                1
              )
            )
          : key(service, record, undefined, true),
      token: Effect.fnUntraced(function* token(service, record, rejected) {
        const name = tokenName(record.service, record.account);
        // Already waiting for a person: asking the service again changes nothing.
        if (record.status === "needs_sign_in") {
          return yield* yield* waiting(record);
        }
        // The account's address is judged again at every use, by today's rules and where connect
        // is today: a device of connect's tailnet named with a port stops being one when connect
        // moves, and no address may be connect's own. The account is left as it is.
        const base = yield* publicUrl;
        if (
          service.site !== undefined &&
          record.site !== undefined &&
          !isSite(service, record.site, placeOf(base))
        ) {
          return yield* signInRequired({
            account: record.account,
            reason: say("credentials.site-not-sent-to", {
              service: nameOf(service),
            }),
            service: record.service,
            sign_in_url: linkOf(base, record),
          });
        }
        if (!signsIn(service)) {
          return yield* key(service, record, rejected, false);
        }
        const known = unsaved.has(name) ? undefined : remembered.get(name);
        if (
          known !== undefined &&
          (yield* turnedOn(service, record)) &&
          (yield* usable(known, rejected))
        ) {
          return Redacted.make(known.access_token);
        }
        return yield* renew(service, record, rejected).pipe(
          Semaphore.withPermits(lockOf(name), 1)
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
