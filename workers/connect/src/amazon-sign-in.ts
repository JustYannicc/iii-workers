// A sign-in as a device of the person's Amazon account, from the button to the saved account.
// Connect asks Amazon for a code pair, shows the person the public code and Amazon's page, and
// asks Amazon to register the device with the pair in the background, at the pace Amazon sets,
// until the person enters the code, the code runs out or Amazon refuses. The device's tokens and
// keys go to the token store and nowhere else. Removing the account removes this device at Amazon.
import { randomInt } from "node:crypto";

import { Clock, Context, Effect, Layer, Option, Redacted } from "effect";
import type { Context as ContextType } from "effect";

import {
  accountIdOf,
  accountsOf,
  announceConnected,
  namedBy,
  noStoreLeft,
  now,
  boundOf,
  personConflict,
  renewalWidens,
  setDefault,
  signInBinding,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { amazonName, deviceClientId, opaqueId } from "./amazon-identity.ts";
import { Amazon, profileOf } from "./amazon.ts";
import type { CodePair, Registered } from "./amazon.ts";
import { oneInApp } from "./app-lock.ts";
import { Attempts } from "./attempts.ts";
import type { Progress } from "./attempts.ts";
import { amazonDomain, isAmazon } from "./contracts.ts";
import type { AmazonService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { accountStartedOn, changedSince, keepSignIn } from "./keep-renewal.ts";
import type { Saying } from "./said-spec.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  crashedAsNotSaved,
  savedAfterwards,
  whileSaving,
} from "./saving-sign-in.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { mayStart } from "./start-service.ts";

/** Where an Amazon sign-in is: waiting for the person, finished, or given up. */
export type AmazonState =
  | {
      readonly _tag: "Waiting";
      readonly name: string;
      readonly code: string;
      readonly link: string;
    }
  | {
      readonly _tag: "Done";
      readonly name: string;
      readonly record: AccountRecord;
    }
  | { readonly _tag: "Failed"; readonly name: string; readonly reason: string };

interface Attempt {
  readonly progress: Progress;
  expiresAt: number;
  /** A renewal: it saves only while the account is still there with this service on (save). */
  readonly renew: boolean;
  /** The suite and account it signs in, so one account has one code waiting at a time. */
  readonly key: string;
  /** The account id of the account under the name when it started, if one was. */
  readonly startedOn: string | undefined;
  state: AmazonState;
}

/** What removing an account did at Amazon: removed its device, could not, or had none to remove. */
export type Deregistered = "deregistered" | "failed" | "none";

/** How long the code page outlives its code, so that its next reload still finds how it ended. */
const PAGE_OUTLIVES_MS = 60_000;

/** Sign-ins in progress at once. */
const MOST_ATTEMPTS = 50;
/** The longest wait between asks after Amazon was busy, as mkb79/Audible waits. */
const MOST_BACKOFF_SECONDS = 60;
const SERIAL_LENGTH = 40;
const SERIAL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A new device's serial: 40 letters and digits, as the apps make theirs. */
const newSerial = (): string =>
  Array.from(
    { length: SERIAL_LENGTH },
    () => SERIAL_ALPHABET[randomInt(SERIAL_ALPHABET.length)]
  ).join("");

/** Amazon's page where the person enters the code. */
export const codeLink = (domain: string): string =>
  `https://www.${domain}/a/code`;

export interface AmazonSignInsCalls {
  /** Start a sign-in and return its id, to read its state by. */
  readonly begin: (
    service: Service,
    account: string,
    /** Whether the name was given rather than made by connect (`named` on a new account). */
    named?: boolean,
    /** A renewal of the account: it makes none and turns on nothing (save). */
    renew?: boolean
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Where a sign-in is, or none when it is unknown or long finished. */
  readonly state: (id: string) => Effect.Effect<AmazonState | undefined>;
  /**
   * For an account of an Amazon device service: remove its device at Amazon, this device only;
   * none for any other service. Never fails: the account is forgotten here whatever Amazon
   * answers, and nothing is written about the account on the way.
   */
  readonly deregister: (
    service: Service,
    record: AccountRecord
  ) => Effect.Effect<Deregistered, never, AccountsEnv | CurrentSettings>;
}

export class AmazonSignIns extends Context.Service<
  AmazonSignIns,
  AmazonSignInsCalls
>()("connect/AmazonSignIns") {}

const refused = signInFailed;

/** What the person is told when a sign-in did not finish; the log gets no more than the kind. */
const reasonOf = (
  service: AmazonService,
  failure: { readonly _tag: string; readonly said?: Saying | undefined }
): Said => {
  const name = nameOf(service);
  if (failure._tag === "TimeoutError") {
    return say("amazon-sign-in.expired", { service: name });
  }
  // A SignInFailed here is one save() raised: said again from the phrase it carries.
  if (failure._tag === "SignInFailed" && failure.said !== undefined) {
    return fromSaid(failure);
  }
  if (failure._tag === "SignInFailed") {
    return say("amazon-sign-in.store");
  }
  return say("amazon-sign-in.not-registered", { service: name });
};

export const amazonSignInsLive: Layer.Layer<
  AmazonSignIns,
  never,
  Attempts | Credentials | Amazon | AccountsEnv | CurrentSettings
> = Layer.effect(
  AmazonSignIns,
  Effect.gen(function* amazonSignIns() {
    const amazon = yield* Amazon;
    const credentials = yield* Credentials;
    const scope = yield* Effect.scope;
    // The asks outlive the request that started them, so they run with the worker's own services.
    const env: ContextType.Context<AccountsEnv | CurrentSettings> =
      yield* Effect.context<AccountsEnv | CurrentSettings>();
    const states = yield* Attempts;
    const attempts = new Map<string, Attempt>();

    const tidy = (at: number) => {
      for (const [id, attempt] of attempts) {
        if (attempt.expiresAt <= at) {
          attempts.delete(id);
        }
      }
    };

    /** Save the account of the device Amazon just registered, as any sign-in's is saved. */
    const save = Effect.fnUntraced(function* save(
      service: AmazonService,
      account: string,
      named: boolean,
      registered: Registered,
      renew: boolean,
      /** The account id of the account under the name when it started, if one was. */
      startedOn: string | undefined
    ) {
      const { customer } = registered;
      // One at a time: a second sign-in for the account sees what the first made of it.
      const made = yield* Effect.gen(function* saving() {
        const others = yield* accountsOf(service.id);
        const existing = others.find((record) => record.account === account);
        // The account under the name is no longer the one it started on.
        if (changedSince(startedOn, existing)) {
          return yield* refused(
            "not_set_up",
            say(renew ? "sign-in.renewal-lost" : "sign-in.account-changed", {
              suite: suiteNameOf(service),
            })
          );
        }
        // A renewal keeps only stores the description still offers: with none left there is
        // nothing it may keep.
        if (renew && noStoreLeft(existing?.sites, service.auth.sites)) {
          return yield* refused(
            "not_set_up",
            say("sign-in.renew-no-store", { suite: suiteNameOf(service) })
          );
        }
        // A renewal keeps to what the account has on, and needs the account: it may have been
        // removed while the code waited.
        if (renew && renewalWidens(existing, [service.id])) {
          return yield* refused(
            "not_set_up",
            say("sign-in.renew-widens", { suite: suiteNameOf(service) })
          );
        }
        // Compared with each record as it is kept: the customer id, or its opaque id where marked.
        const conflict = personConflict(
          others,
          account,
          customer.id,
          undefined,
          true
        );
        if (conflict?.kind === "wrong_person") {
          // No identity and no label is said: either may be Amazon's own words.
          return yield* refused(
            "wrong_person",
            say("amazon-sign-in.wrong-person", { service: nameOf(service) })
          );
        }
        if (conflict?.kind === "already_connected") {
          return yield* refused(
            "already_connected",
            say("amazon-sign-in.already-connected", {
              service: nameOf(service),
            })
          );
        }
        const clientId = deviceClientId(registered.serial, registered.type);
        const accountId = yield* accountIdOf(existing);
        const { expiry: saved, written } = yield* credentials
          .save(service.id, account, clientId, registered.tokens, true, {
            accountId,
            existed: existing !== undefined,
            extras: {
              adp_token: Redacted.value(registered.adpToken),
              device: {
                customer_id: customer.id,
                serial: registered.serial,
                type: registered.type,
              },
              device_private_key: Redacted.value(registered.privateKey),
            },
          })
          .pipe(
            Effect.mapError(() =>
              refused("store", say("amazon-sign-in.not-saved"))
            )
          );
        const at = yield* now;
        const naming = namedBy(existing, named);
        // The customer id and the device (client_id is the hex of its serial and type) stay in the
        // grant just saved: the record, which any worker can read, keeps the opaque id, marked, and
        // the name the person gave the account, or "Amazon account": never a name of Amazon's.
        const fresh: AccountRecord = {
          account,
          account_id: accountId,
          checked_at: at,
          began_at: at,
          connected_at: existing?.connected_at ?? at,
          ...saved,
          identity: {
            id: opaqueId(customer.id),
            name: amazonName({ account, ...naming }),
          },
          identity_hashed: true,
          ...naming,
          on: { [service.id]: boundOf(service) },
          renewed_at: at,
          scopes: [],
          service: service.id,
          ...signInBinding(service),
          sites: service.auth.sites,
          status: "connected",
        };
        // A name signed in again keeps the labels a person gave it.
        const record =
          existing?.labels === undefined
            ? fresh
            : { ...fresh, labels: existing.labels };
        // A renewal goes in only while the account is still the one it was checked against.
        yield* keepSignIn(
          {
            existing,
            grants: credentials,
            lostAs: "not_set_up",
            renew,
            service,
            written,
          },
          record
        );
        return { at, first: others.length === 0, record };
      }).pipe(oneInApp(service.id));
      const { at: savedAt, first, record: saved } = made;
      yield* savedAfterwards(
        Effect.gen(function* afterwards() {
          if (first) {
            yield* setDefault(service.id, account);
          }
          yield* announceConnected(service.name, saved, savedAt, "");
        })
      );
      return saved;
    });

    /**
     * Ask Amazon to register the device until the person enters the code or it runs out, then
     * save it. The code's time bounds the asking only: a device Amazon registered is saved whole.
     */
    const wait = (
      attempt: Attempt,
      service: AmazonService,
      account: string,
      named: boolean,
      serial: string,
      pair: CodePair,
      seconds: number
    ) =>
      Effect.gen(function* waiting() {
        const profile = profileOf(service);
        const domain = amazonDomain(service);
        let busy = 0;
        for (;;) {
          // Amazon's interval while it waits; longer each time it was busy, up to a minute.
          const pause =
            busy === 0
              ? pair.intervalSeconds
              : Math.min(
                  MOST_BACKOFF_SECONDS,
                  pair.intervalSeconds * 2 ** Math.min(busy, 4)
                );
          yield* Effect.sleep(`${pause} seconds`);
          const polled = yield* amazon.register({
            domain,
            pair,
            profile,
            serial,
          });
          if (polled._tag === "Done") {
            return polled.registered;
          }
          busy = polled._tag === "Retry" ? busy + 1 : 0;
        }
      }).pipe(
        Effect.timeout(`${seconds} seconds`),
        Effect.flatMap((registered) =>
          whileSaving(
            attempt,
            save(
              service,
              account,
              named,
              registered,
              attempt.renew,
              attempt.startedOn
            )
          )
        ),
        crashedAsNotSaved(refused("store", say("amazon-sign-in.not-saved"))),
        Effect.matchEffect({
          onFailure: (failure) =>
            // The row hears of the end first: whoever then sees it here finds it ended there too.
            Effect.gen(function* failed() {
              yield* Effect.logWarning(`amazon sign-in ended: ${failure._tag}`);
              const reason = reasonOf(service, failure);
              yield* attempt.progress.failed(reason);
              attempt.state = {
                _tag: "Failed",
                name: service.name,
                reason: reason.text,
              };
            }),
          onSuccess: (record) =>
            Effect.gen(function* done() {
              yield* attempt.progress.done(record.account);
              attempt.state = { _tag: "Done", name: service.name, record };
            }),
        })
      );

    return AmazonSignIns.of({
      begin: Effect.fn("amazonSignIn.begin")(function* begin(
        given,
        account,
        named = false,
        renew = false
      ) {
        yield* mayStart(given);
        if (!isAmazon(given)) {
          return yield* refused(
            "not_set_up",
            say("amazon-sign-in.not-amazon", { service: nameOf(given) })
          );
        }
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        // One code waits per account: starting again shows the one already waiting, and asks
        // Amazon for no new device. A renewal and a sign-in that may make the account never share
        // one: each saves by its own rule.
        // A renewal keeps only stores the description still offers: with none left there is
        // nothing to renew, and Amazon is asked for nothing.
        if (renew) {
          const had = yield* storedAccount({
            account,
            service: suiteOf(given),
          });
          if (
            Option.isSome(had) &&
            noStoreLeft(had.value.sites, given.auth.sites)
          ) {
            return yield* refused(
              "not_set_up",
              say("sign-in.renew-no-store", { suite: suiteNameOf(given) })
            );
          }
        }
        const key = `${suiteOf(given)}\u0000${account}\u0000${renew ? "again" : "new"}`;
        for (const [id, waiting] of attempts) {
          if (waiting.key === key && waiting.state._tag === "Waiting") {
            return id;
          }
        }
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* refused("busy", say("amazon-sign-in.busy"));
        }
        const domain = amazonDomain(given);
        const serial = newSerial();
        const pair = yield* amazon
          .codePair({ domain, profile: profileOf(given), serial })
          .pipe(
            Effect.tapError((failure) =>
              Effect.logWarning(`amazon sign-in not started: ${failure._tag}`)
            ),
            Effect.mapError(() =>
              refused(
                "service",
                say("amazon-sign-in.no-code", { service: nameOf(given) })
              )
            )
          );
        const { sign_in_minutes: minutes } = yield* settings.get;
        const seconds = Math.min(minutes * 60, pair.expiresInSeconds);
        const id = crypto.randomUUID();
        // The account it starts on: a consent for it never signs in another made since.
        const startedOn = yield* accountStartedOn(suiteOf(given), account);
        // Counted from the code, as the wait for it is: Amazon may have taken a while to give it.
        const codeAt = yield* Clock.currentTimeMillis;
        const expiresAt = codeAt + minutes * 60_000 + PAGE_OUTLIVES_MS;
        const attempt: Attempt = {
          expiresAt,
          key,
          progress: yield* states.start(given.id, expiresAt, id, {
            timeout: say("amazon-sign-in.expired", { service: nameOf(given) }),
          }),
          startedOn,
          renew,
          state: {
            _tag: "Waiting",
            code: pair.publicCode,
            link: codeLink(domain),
            name: given.name,
          },
        };
        attempts.set(id, attempt);
        yield* wait(attempt, given, account, named, serial, pair, seconds).pipe(
          Effect.provideContext(env),
          Effect.forkIn(scope)
        );
        return id;
      }),
      deregister: (service, record) =>
        Effect.gen(function* deregister() {
          if (!isAmazon(service)) {
            return "none" as const;
          }
          // A token that works now, renewed first when it is due, as mkb79/Audible does; as a
          // trial, so a refusal does not mark an account that is about to go.
          const token = yield* credentials.trial(service, record);
          yield* amazon.deregister({ domain: amazonDomain(service), token });
          yield* Effect.logInfo(`removed ${record.account}'s device at Amazon`);
          return "deregistered" as const;
        }).pipe(
          // Amazon not answering holds a removal up for no longer than this.
          Effect.timeout("20 seconds"),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "its device was not removed at Amazon",
              cause
            ).pipe(Effect.as("failed" as const))
          )
        ),
      state: (id) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) => {
            tidy(at);
            return attempts.get(id)?.state;
          })
        ),
    });
  })
);
