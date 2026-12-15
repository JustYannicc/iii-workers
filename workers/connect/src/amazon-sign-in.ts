// A sign-in as a device of the person's Amazon account, from the button to the saved account.
// Connect asks Amazon for a code pair, shows the person the public code and Amazon's page, and
// asks Amazon to register the device with the pair in the background, at the pace Amazon sets,
// until the person enters the code, the code runs out or Amazon refuses. The device's tokens and
// keys go to the token store and nowhere else. Removing the account removes this device at Amazon.
import { randomInt } from "node:crypto";

import { Clock, Context, Effect, Layer, Redacted } from "effect";
import type { Context as ContextType } from "effect";

import {
  accountsOf,
  announceConnected,
  now,
  originOf,
  personConflict,
  saveAccount,
  setDefault,
  signInBinding,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { Amazon, profileOf } from "./amazon.ts";
import type { CodePair, Registered } from "./amazon.ts";
import { amazonDomain, isAmazon, SignInFailed } from "./contracts.ts";
import type { AmazonService, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";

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
  readonly expiresAt: number;
  /** The suite and account it signs in, so one account has one code waiting at a time. */
  readonly key: string;
  state: AmazonState;
}

/** What removing an account did at Amazon: removed its device, could not, or had none to remove. */
export type Deregistered = "deregistered" | "failed" | "none";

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

/** The OAuth client id Amazon derives from a device's serial and type, as hex. */
export const deviceClientId = (serial: string, type: string): string =>
  Buffer.from(`${serial}#${type}`).toString("hex");

/** Amazon's page where the person enters the code. */
export const codeLink = (domain: string): string =>
  `https://www.${domain}/a/code`;

export interface AmazonSignInsCalls {
  /** Start a sign-in and return its id, to read its state by. */
  readonly begin: (
    service: Service,
    account: string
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

const refused = (kind: SignInFailed["kind"], reason: string) =>
  new SignInFailed({ kind, reason });

/** What the person is told when a sign-in did not finish; the log gets no more than the kind. */
const reasonOf = (
  service: AmazonService,
  failure: { readonly _tag: string; readonly reason?: string }
): string => {
  if (failure._tag === "TimeoutError") {
    return `The code ran out before it was entered at Amazon. Start ${service.name}'s sign-in again.`;
  }
  if (failure._tag === "SignInFailed") {
    return failure.reason ?? "The sign-in could not be saved.";
  }
  return `Amazon did not register the device for ${service.name}. Start the sign-in again.`;
};

export const amazonSignInsLive: Layer.Layer<
  AmazonSignIns,
  never,
  Credentials | Amazon | AccountsEnv | CurrentSettings
> = Layer.effect(
  AmazonSignIns,
  Effect.gen(function* amazonSignIns() {
    const amazon = yield* Amazon;
    const credentials = yield* Credentials;
    const scope = yield* Effect.scope;
    // The asks outlive the request that started them, so they run with the worker's own services.
    const env: ContextType.Context<AccountsEnv | CurrentSettings> =
      yield* Effect.context<AccountsEnv | CurrentSettings>();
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
      registered: Registered
    ) {
      const { customer } = registered;
      const others = yield* accountsOf(service.id);
      const existing = others.find((record) => record.account === account);
      const conflict = personConflict(others, account, customer.id, undefined);
      if (conflict?.kind === "wrong_person") {
        return yield* refused(
          "wrong_person",
          `"${account}" is ${conflict.record.identity.name}, but the code was entered as ${customer.name}. Enter it as ${conflict.record.identity.name}, or give this one a name of its own.`
        );
      }
      if (conflict?.kind === "already_connected") {
        return yield* refused(
          "already_connected",
          `${customer.name} is already connected as "${conflict.record.account}".`
        );
      }
      const clientId = deviceClientId(registered.serial, registered.type);
      const saved = yield* credentials
        .save(service.id, account, clientId, registered.tokens, true, {
          adp_token: Redacted.value(registered.adpToken),
          device: {
            customer_id: customer.id,
            serial: registered.serial,
            type: registered.type,
          },
          device_private_key: Redacted.value(registered.privateKey),
        })
        .pipe(
          Effect.mapError(() =>
            refused(
              "store",
              "The device was registered but could not be saved here. Remove it at Amazon and try again in a moment."
            )
          )
        );
      const at = yield* now;
      const fresh: AccountRecord = {
        account,
        checked_at: at,
        client_id: clientId,
        connected_at: existing?.connected_at ?? at,
        ...saved,
        identity: { id: customer.id, name: customer.name },
        on: { [service.id]: originOf(service.api.base_url) },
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
      yield* saveAccount(record);
      if (others.length === 0) {
        yield* setDefault(service.id, account);
      }
      yield* announceConnected(service.name, record, at, "");
      return record;
    });

    /**
     * Ask Amazon to register the device until the person enters the code or it runs out, then
     * save it. The code's time bounds the asking only: a device Amazon registered is saved whole.
     */
    const wait = (
      attempt: Attempt,
      service: AmazonService,
      account: string,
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
        Effect.flatMap((registered) => save(service, account, registered)),
        Effect.matchEffect({
          onFailure: (failure) =>
            Effect.logWarning(`amazon sign-in ended: ${failure._tag}`).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  attempt.state = {
                    _tag: "Failed",
                    name: service.name,
                    reason: reasonOf(service, failure),
                  };
                })
              )
            ),
          onSuccess: (record) =>
            Effect.sync(() => {
              attempt.state = { _tag: "Done", name: service.name, record };
            }),
        })
      );

    return AmazonSignIns.of({
      begin: Effect.fn("amazonSignIn.begin")(function* begin(given, account) {
        if (!isAmazon(given)) {
          return yield* refused(
            "not_set_up",
            `${given.name} does not sign in as an Amazon device.`
          );
        }
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        // One code waits per account: starting again shows the one already waiting, and asks
        // Amazon for no new device.
        const key = `${suiteOf(given)}\u0000${account}`;
        for (const [id, waiting] of attempts) {
          if (waiting.key === key && waiting.state._tag === "Waiting") {
            return id;
          }
        }
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* refused(
            "busy",
            "Too many sign-ins were started and not finished. Wait a few minutes and try again."
          );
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
                `Amazon did not give a code for ${given.name}. Try again in a moment.`
              )
            )
          );
        const { sign_in_minutes: minutes } = yield* settings.get;
        const seconds = Math.min(minutes * 60, pair.expiresInSeconds);
        const id = crypto.randomUUID();
        const attempt: Attempt = {
          // Kept a while past the code's time, so a finished one can still be shown.
          expiresAt: at + minutes * 60 * 1000,
          key,
          state: {
            _tag: "Waiting",
            code: pair.publicCode,
            link: codeLink(domain),
            name: given.name,
          },
        };
        attempts.set(id, attempt);
        yield* wait(attempt, given, account, serial, pair, seconds).pipe(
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
