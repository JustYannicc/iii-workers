import type { Redacted } from "effect";
import { Clock, Effect, Option, Schema } from "effect";
// A service a stock worker carries, such as iii's slack or github: the stock worker takes its
// credential by reference in its own settings (secret://NAME), and connect keeps that secret
// holding the account's current token or key. The stock worker never learns connect is there.
//
// A service's description only proposes a delivery (delivery-rules.ts says what may be). Nothing
// is handed over until a person allows exactly that on connect's deliver page, through a one-time
// question (delivery-offers.ts). Once the proposal, the suite, the account, the readers allowed
// or the settings that read the secret no longer match what was allowed, connect takes it back:
// it deletes the secret it made and forgets the delivery.
//
// This holds a description to what a person allowed. It cannot stop a worker that calls connect's
// functions itself: on an engine whose port is open to every worker, any of them can also make
// itself a reader of a secret. That boundary is the engine's.
import { saidOnce } from "iii-effect";

import {
  accountsOf,
  findAccount,
  onOf,
  services,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { copyOnlyRefusal, usedOnlyThroughCopy } from "./copy-only.ts";
import { Credentials } from "./credentials.ts";
import { copies, grantOf } from "./declared-copy-records.ts";
import { acceptedFor, closedToWorkers } from "./declared-entries.ts";
import {
  checkBasics,
  checkDelivery,
  deliveryKey,
  perAccount,
  proposalOf,
  readSettings,
  sameTarget,
  TargetSchema,
} from "./delivery-rules.ts";
import type { SettingsRead, Target } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { collection } from "./records.ts";
import { atSite } from "./sites.ts";
import { secretRef, TokenStore } from "./token-store.ts";

// A stock worker reads the token itself, so it is renewed this long before it runs out: longer
// than the ten minutes between connect's checks.
const AHEAD_MS = 15 * 60 * 1000;

/** A delivery a person allowed, and a fingerprint of what connect last wrote there. */
const Allowed = Schema.Struct({
  ...TargetSchema.fields,
  bindings: Schema.Array(Schema.String),
  confirmed_at: Schema.String,
  key: Schema.String,
  service: Schema.String,
  written: Schema.String,
  /**
   * The id of the account the person allowed it for (account_id), as it was on the Allow page: an
   * account removed and made again under the same name is not the one allowed. Missing on a
   * delivery allowed before connect recorded it.
   */
  account_id: Schema.optionalKey(Schema.String),
  /**
   * Which credential the account held when the person allowed it (grantOf): one signed in, renewed
   * or linked again since is not the one allowed, for a declared id. Missing on a delivery allowed
   * before connect recorded it.
   */
  grant: Schema.optionalKey(Schema.String),
});
export type AllowedDelivery = typeof Allowed.Type;

/** Allowed deliveries, by service, and by account when one per account. */
export const deliveries = collection("connect.deliveries", Allowed);

/**
 * Where each proposed delivery of a service stands, for the page: one per connected account of
 * its suite when it is one per account. Confirmed only while it matches what was allowed.
 */
export const deliveryStates = Effect.fn("connect.deliveryStates")(
  function* deliveryStates(service: Service, read?: SettingsRead) {
    if (service.deliver === undefined) {
      return [];
    }
    const accounts = perAccount(service)
      ? (yield* accountsOf(suiteOf(service))).map((record) => record.account)
      : [undefined];
    const states = yield* Effect.all(
      accounts.map((account) =>
        Effect.gen(function* stateOf() {
          const proposal = yield* proposalOf(service, account);
          if (Option.isNone(proposal)) {
            return [];
          }
          const target = proposal.value;
          const allowed = yield* deliveries.get(
            deliveryKey(service.id, target.account, perAccount(service))
          );
          // checkDelivery fails with nothing typed: a state read that dies fails this whole read,
          // so auth::get_token hands out nothing then. What it cannot read it says (unreadable),
          // after the rules that need no settings, a key only its owner reads among them.
          const checked = yield* checkDelivery(service.id, target, read);
          const confirmed =
            Option.isSome(allowed) &&
            sameTarget(target, allowed.value) &&
            (Option.isNone(checked.why) || checked.unreadable);
          // Not offered where the confirm would refuse it: an id a file names or a declaration
          // took before, or one connect cannot tell. One allowed already is still shown.
          if (!confirmed && Option.isSome(yield* declaredHere(service))) {
            return [];
          }
          return [
            {
              account: target.account,
              // Still allowed while settings cannot all be read: it keeps running meanwhile.
              confirmed,
              secret: target.secret,
              worker: target.worker,
            },
          ];
        })
      )
    );
    return states.flat();
  }
);

/** Delete the secret connect made, if it still holds what connect wrote. */
const dropSecret = Effect.fn("connect.dropSecret")(function* dropSecret(
  allowed: AllowedDelivery
) {
  if (Option.isSome(yield* holdsOurs(allowed))) {
    yield* (yield* TokenStore).remove(allowed.secret);
  }
});

/** Delete the secret connect made, and forget the delivery. */
export const takeBack = Effect.fn("connect.takeBack")(function* takeBack(
  allowed: AllowedDelivery
) {
  yield* dropSecret(allowed);
  yield* deliveries.remove(allowed.key);
  yield* Effect.logInfo(
    `delivery taken back: ${allowed.service} from ${allowed.worker}`
  );
});

/**
 * Why a delivery already made for this key cannot become `shown`, if it cannot: another suite's
 * sign-in, or the same secret for another worker.
 */
const whyNotOver = (
  service: Service,
  already: Option.Option<AllowedDelivery>,
  shown: Target
): Option.Option<string> => {
  if (Option.isNone(already)) {
    return Option.none();
  }
  // A delivery is of one suite's sign-in: a service moved to another suite starts over, after the
  // one made is taken back, never by writing another suite's token where this one went.
  if (already.value.suite !== shown.suite) {
    return Option.some(
      `${service.name}'s ${already.value.suite} sign-in is handed to ${already.value.worker} already; it is taken back at the next check, and can be allowed again after.`
    );
  }
  // Its readers are fixed when a secret is made: another worker needs a secret of its own.
  return already.value.secret === shown.secret &&
    already.value.worker !== shown.worker
    ? Option.some(
        `${secretRef(shown.secret)} is read by ${already.value.worker}; give ${shown.worker} a secret of its own.`
      )
    : Option.none();
};

/**
 * Why no new Allow is given here, if it is not: an id a file names or a declaration took before,
 * the very test that closes it to workers, or one connect cannot tell, since the file decides where
 * it goes whether it reads now or not. A delivery allowed already is kept current as before; an
 * Allow that is already in place and intact has answered before this is asked.
 */
export const declaredHere = Effect.fn("connect.declaredHere")(
  function* declaredHere(service: Service) {
    const declared = yield* closedToWorkers(service.id).pipe(
      Effect.catchCause(() => Effect.succeed(true))
    );
    return declared
      ? Option.some(
          `${service.name} is kept where whoever runs this server declared it, so it is not allowed here.`
        )
      : Option.none<string>();
  }
);

/**
 * Allow a delivery, as a person does on connect's deliver page: exactly `shown`, with the settings
 * entries that read it as they were shown, all of which must still be so. The secret is made now,
 * and only if it does not exist yet, so a secret someone else made is never written. Some(reason)
 * when it cannot be allowed.
 */
export const confirmDelivery = Effect.fn("connect.confirmDelivery")(
  function* confirmDelivery(
    service: Service,
    shown: Target,
    shownBindings: readonly string[]
  ) {
    if (yield* usedOnlyThroughCopy(service)) {
      return yield* copyOnlyRefusal(service);
    }
    const proposal = yield* proposalOf(service, shown.account);
    const checked = yield* checkDelivery(service.id, shown);
    if (Option.isSome(checked.why)) {
      return checked.why;
    }
    if (
      Option.isNone(proposal) ||
      !sameTarget(proposal.value, shown) ||
      checked.bindings.join(",") !== [...shownBindings].toSorted().join(",")
    ) {
      return Option.some(
        `${service.name} asks for something else now. Look at it again before allowing it.`
      );
    }
    const key = deliveryKey(service.id, shown.account, perAccount(service));
    const already = yield* deliveries.get(key);
    // Allowed already, and the secret still holds what connect wrote: nothing to do. One deleted
    // from outside is made again.
    const intact =
      Option.isSome(already) && Option.isSome(yield* holdsOurs(already.value));
    if (Option.isSome(already) && sameTarget(already.value, shown) && intact) {
      return Option.none<string>();
    }
    const declared = yield* declaredHere(service);
    if (Option.isSome(declared)) {
      return declared;
    }
    const over = whyNotOver(service, already, shown);
    if (Option.isSome(over)) {
      return over;
    }
    const found = yield* findAccount(
      shown.suite,
      shown.account,
      service.id
    ).pipe(Effect.option);
    if (Option.isNone(found) || found.value.status !== "connected") {
      return Option.some(`Connect ${service.name} first.`);
    }
    const token = yield* (yield* Credentials).token(
      atSite(service, found.value.site),
      found.value
    );
    const store = yield* TokenStore;
    // Over the secret connect made for this delivery before, if it still holds what connect
    // wrote; else only a new one.
    const current =
      Option.isSome(already) && already.value.secret === shown.secret
        ? yield* holdsOurs(already.value)
        : Option.none<Redacted.Redacted>();
    const made = yield* store.write(shown.secret, token, current, [
      shown.worker,
    ]);
    if (!made) {
      return Option.some(
        `${secretRef(shown.secret)} exists already and is not one connect made: choose another name for it.`
      );
    }
    // The new record first: a failure after it leaves an old secret to delete, never a new one
    // nobody keeps.
    const allowed = {
      ...shown,
      bindings: checked.bindings,
      confirmed_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      key,
      service: service.id,
      written: yield* fingerprintOf(token),
    };
    const accountId = found.value.account_id;
    const grant = grantOf(found.value);
    yield* deliveries.set(
      key,
      accountId === undefined
        ? { ...allowed, grant }
        : { ...allowed, account_id: accountId, grant }
    );
    if (Option.isSome(already) && already.value.secret !== shown.secret) {
      yield* dropSecret(already.value);
    }
    yield* Effect.logInfo(
      `delivery allowed: ${service.id} (${shown.account}) to ${shown.worker} as ${shown.secret}`
    );
    return Option.none<string>();
  }
);

/** The token to hand over now: renewed when it runs out within the margin. */
export const freshToken = Effect.fn("connect.freshToken")(function* freshToken(
  given: Service,
  record: AccountRecord
) {
  const service = atSite(given, record.site);
  const credentials = yield* Credentials;
  const token = yield* credentials.token(service, record);
  // As the account stands after that, which may just have renewed it.
  const now = Option.getOrElse(yield* storedAccount(record), () => record);
  if (now.expires_at === undefined) {
    return token;
  }
  const at = yield* Clock.currentTimeMillis;
  const ends = Date.parse(now.expires_at);
  const began = Date.parse(now.renewed_at ?? now.connected_at);
  // Fifteen minutes ahead, or half the token's life when it is shorter than that.
  const margin = Math.min(AHEAD_MS, (ends - began) / 2);
  // Handing back the token it has makes connect renew it now.
  return ends - at < margin
    ? yield* credentials.token(service, now, token)
    : token;
});

/**
 * Keep one allowed delivery current, or take it back when it no longer matches what was allowed:
 * the proposal, the suite, the account (removed), or the readers the operator allows.
 */
const deliverOne = Effect.fn("connect.deliver")(function* deliver(
  allowed: AllowedDelivery,
  given: Service | undefined,
  read: SettingsRead | undefined
) {
  const proposal =
    given === undefined
      ? Option.none()
      : yield* proposalOf(given, allowed.account);
  const found = yield* findAccount(allowed.suite, allowed.account).pipe(
    Effect.option
  );
  // A service that is gone first: nothing else needs to be asked.
  if (given === undefined) {
    yield* takeBack(allowed);
    return;
  }
  // What needs no settings next: its proposal (fixed or one per account), the readers allowed,
  // the name, the account.
  const basic = yield* checkBasics(allowed.service, allowed);
  if (
    Option.isNone(proposal) ||
    !sameTarget(proposal.value, allowed) ||
    allowed.key !==
      deliveryKey(allowed.service, allowed.account, perAccount(given)) ||
    Option.isSome(basic) ||
    Option.isNone(found) ||
    // Turned off for the account: its token is the whole sign-in's, and nobody uses it there now.
    !Object.hasOwn(onOf(found.value), allowed.service)
  ) {
    yield* takeBack(allowed);
    return;
  }
  // Then another worker's settings reading the secret. Its own worker pointing at it afterwards
  // is what it is for; settings that cannot all be read now are checked next time, and the
  // delivery is kept current meanwhile.
  if (read !== undefined) {
    const checked = yield* checkDelivery(allowed.service, allowed, read);
    if (Option.isSome(checked.why) && !checked.unreadable) {
      yield* takeBack(allowed);
      return;
    }
  }
  // An account waiting for a person keeps what it had until it is signed in again.
  if (found.value.status !== "connected") {
    return;
  }
  const token = yield* freshToken(given, found.value);
  const store = yield* TokenStore;
  // Only over what connect wrote last: a secret gone, or written by someone else, is left alone.
  const current = yield* holdsOurs(allowed);
  const next = yield* fingerprintOf(token);
  if (Option.isNone(current) || allowed.written === next) {
    return;
  }
  const written = yield* store.write(allowed.secret, token, current, [
    allowed.worker,
  ]);
  if (written) {
    yield* deliveries.set(allowed.key, {
      ...allowed,
      written: next,
    });
    yield* Effect.logInfo(
      `delivered ${allowed.suite} (${allowed.account}) to ${allowed.worker} as ${allowed.secret}`
    );
  }
});

/** Take back every delivery of a service: when whoever runs the engine removes it. */
export const takeBackService = Effect.fn("connect.takeBackService")(
  function* takeBackService(service: string) {
    const allowed = yield* deliveries.list;
    yield* Effect.forEach(
      allowed.filter((each) => each.service === service),
      takeBack,
      { discard: true }
    );
  }
);

/**
 * Whether the account a delivery was allowed for is still there and still that account with that
 * credential: the same account_id the Allow page saw, holding the same grant. One allowed before
 * connect recorded them counts as there while an account of its name is. Asked only for a declared
 * id: a delivery no declaration holds follows its account wherever it is signed in.
 */
export const allowAlive = Effect.fn("connect.allowAlive")(function* allowAlive(
  allowed: AllowedDelivery
) {
  const stored = yield* storedAccount({
    account: allowed.account,
    service: allowed.suite,
  });
  if (Option.isNone(stored)) {
    return false;
  }
  return (
    (allowed.account_id === undefined ||
      stored.value.account_id === allowed.account_id) &&
    (allowed.grant === undefined || grantOf(stored.value) === allowed.grant)
  );
});

/**
 * Takes back a delivery of a declared id whose allow died. Its secret is deleted only when no
 * declared copy is kept under that name: there the copy's own rules decide, and a value a
 * sign-in on the page wrote there is never deleted by a delivery's record, even when it happens
 * to match what the delivery wrote.
 */
const takeBackDead = Effect.fn("connect.takeBackDead")(function* takeBackDead(
  allowed: AllowedDelivery
) {
  // The store keys a secret by its exact name: only a copy under that very name keeps it.
  const copied = (yield* copies.list).some(
    (copy) => copy.secret === allowed.secret
  );
  if (!copied) {
    yield* takeBack(allowed);
    return;
  }
  yield* deliveries.remove(allowed.key);
  yield* Effect.logInfo(
    `delivery forgotten, its name kept by a declared copy: ${allowed.service}`
  );
});

/** Keep every allowed delivery current, or take it back. Runs with connect's scheduled check. */
export const deliverAll = Effect.fn("connect.deliverAll")(
  function* deliverAll() {
    // A delivery of a declared id is the declaration's to hand over (declared-copies.ts), never
    // this check's to keep current: only one whose account is gone, or made again since the
    // person allowed it, is taken back here, since an allow dies with its account.
    const listed = yield* deliveries.list;
    const allowed: AllowedDelivery[] = [];
    for (const each of listed) {
      if ((yield* acceptedFor(each.service)) === undefined) {
        allowed.push(each);
        continue;
      }
      // One delivery whose account cannot be read now stops nothing else: it is looked at again
      // at the next check, and kept meanwhile.
      yield* allowAlive(each).pipe(
        Effect.flatMap((alive) => (alive ? Effect.void : takeBackDead(each))),
        Effect.catchCause((cause) =>
          Effect.logWarning(`could not take back ${each.service}`, cause)
        )
      );
    }
    if (allowed.length === 0) {
      return;
    }
    const known = yield* services.list;
    // The engine's settings, read once for every delivery in this run.
    const read = Option.getOrUndefined(
      yield* readSettings().pipe(
        saidOnce("Reading the engine's settings for deliveries")
      )
    );
    yield* Effect.forEach(
      allowed,
      (each) =>
        deliverOne(
          each,
          known.find((service) => service.id === each.service),
          read
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`could not deliver ${each.service}`, cause)
          )
        ),
      { concurrency: 4, discard: true }
    );
  }
);
