// A sign-in through AWS IAM Identity Center, from the form to the saved account. Connect starts a
// device authorization for the account's access portal, shows the person AWS's link and code,
// and asks AWS for the token in the background at the pace AWS sets until the person approves,
// declines or runs out of time. One sign-in per access portal: its start URL names the account.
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
  publicUrl,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { isRegion } from "./addresses.ts";
import { isCenter, SignInFailed } from "./contracts.ts";
import type { CenterService, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { IdentityCenter } from "./identity-center.ts";
import type { Device } from "./identity-center.ts";
import type { OAuthRejected, OAuthUnavailable, Tokens } from "./oauth.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { Roles } from "./signed.ts";
import { atSite, siteOf, placeOf } from "./sites.ts";

type PollFailure = OAuthRejected | OAuthUnavailable;

/** Where a device sign-in is: waiting for the person, finished, or given up. */
export type DeviceState =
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
  state: DeviceState;
}

/** Device sign-ins in progress at once. */
const MOST_ATTEMPTS = 50;
/** How much longer to wait between asks when AWS says slow_down, as RFC 8628 says. */
const SLOWER_SECONDS = 5;

export interface DeviceSignInsCalls {
  /** Start a sign-in and return its id, to read its state by. */
  readonly begin: (
    service: Service,
    account: string,
    site: string | undefined,
    region: string | undefined
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Where a sign-in is, or none when it is unknown or long finished. */
  readonly state: (id: string) => Effect.Effect<DeviceState | undefined>;
}

export class DeviceSignIns extends Context.Service<
  DeviceSignIns,
  DeviceSignInsCalls
>()("connect/DeviceSignIns") {}

const refused = (kind: SignInFailed["kind"], reason: string) =>
  new SignInFailed({ kind, reason });

export const deviceSignInsLive: Layer.Layer<
  DeviceSignIns,
  never,
  Credentials | IdentityCenter | Roles | AccountsEnv | CurrentSettings
> = Layer.effect(
  DeviceSignIns,
  Effect.gen(function* deviceSignIns() {
    const center = yield* IdentityCenter;
    const credentials = yield* Credentials;
    const roles = yield* Roles;
    const scope = yield* Effect.scope;
    // The polls outlive the request that started them, so they run with the worker's own services.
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

    /** Save the account the person just approved, as an OAuth sign-in's is saved. */
    const save = Effect.fnUntraced(function* save(
      service: CenterService,
      account: string,
      site: string,
      region: string,
      device: Device,
      tokens: Tokens
    ) {
      const startUrl = `https://${site}/start`;
      const others = yield* accountsOf(service.id);
      const existing = others.find((record) => record.account === account);
      if (existing !== undefined && existing.site !== site) {
        return yield* refused(
          "site",
          `"${account}" is connected to ${existing.site ?? "another address"} now. Give this one a name of its own.`
        );
      }
      const conflict = personConflict(others, account, startUrl, site);
      if (conflict !== undefined) {
        return yield* refused(
          "already_connected",
          `${site} is already connected as "${conflict.record.account}".`
        );
      }
      const saved = yield* credentials
        .save(service.id, account, device.client.id, tokens, true, {
          client_expires_at: device.client.expiresAt,
          client_secret: Redacted.value(device.client.secret),
        })
        .pipe(
          Effect.mapError(() =>
            refused(
              "store",
              "The sign-in worked but could not be saved here. Try again in a moment."
            )
          )
        );
      const at = yield* now;
      const fresh: AccountRecord = {
        account,
        checked_at: at,
        client_id: device.client.id,
        connected_at: existing?.connected_at ?? at,
        ...saved,
        identity: { id: startUrl, name: site },
        on: {
          [service.id]: originOf(atSite(service, site, region).api.base_url),
        },
        region,
        renewed_at: at,
        scopes: service.auth.scopes,
        service: service.id,
        site,
        status: "connected",
      };
      // A name signed in again keeps the labels a person gave it.
      const record =
        existing?.labels === undefined
          ? fresh
          : { ...fresh, labels: existing.labels };
      // Keys of roles asked for under an earlier sign-in of this name are not this one's.
      yield* roles.forget(service.id, account);
      yield* saveAccount(record);
      if (others.length === 0) {
        yield* setDefault(service.id, account);
      }
      yield* announceConnected(service.name, record, at, "");
      return record;
    });

    /** Ask AWS for the token until the person decides or the code runs out. */
    const wait = (
      attempt: Attempt,
      service: CenterService,
      account: string,
      site: string,
      region: string,
      device: Device
    ) =>
      Effect.gen(function* waiting() {
        const ask = (interval: number): Effect.Effect<Tokens, PollFailure> =>
          Effect.sleep(`${interval} seconds`).pipe(
            Effect.andThen(
              center.poll({
                client: device.client,
                deviceCode: device.deviceCode,
                region,
              })
            ),
            Effect.flatMap((polled) =>
              polled._tag === "Done"
                ? Effect.succeed(polled.tokens)
                : ask(interval + (polled.slower ? SLOWER_SECONDS : 0))
            )
          );
        const tokens = yield* ask(device.intervalSeconds);
        return yield* save(service, account, site, region, device, tokens);
      }).pipe(
        Effect.timeout(`${device.expiresInSeconds} seconds`),
        Effect.matchEffect({
          onFailure: (failure) =>
            Effect.sync(() => {
              attempt.state = {
                _tag: "Failed",
                name: service.name,
                reason: reasonOf(service, failure),
              };
            }),
          onSuccess: (record) =>
            Effect.sync(() => {
              attempt.state = { _tag: "Done", name: service.name, record };
            }),
        })
      );

    return DeviceSignIns.of({
      begin: Effect.fn("deviceSignIn.begin")(
        function* begin(given, account, site, region) {
          if (!isCenter(given)) {
            return yield* refused(
              "not_set_up",
              `${given.name} does not sign in through IAM Identity Center.`
            );
          }
          const at = yield* Clock.currentTimeMillis;
          tidy(at);
          if (attempts.size >= MOST_ATTEMPTS) {
            return yield* refused(
              "busy",
              "Too many sign-ins were started and not finished. Wait a few minutes and try again."
            );
          }
          const existing = (yield* accountsOf(given.id)).find(
            (record) => record.account === account
          );
          const chosen = yield* siteOf(
            given,
            account,
            existing,
            site,
            placeOf(yield* publicUrl)
          );
          const where = existing?.region ?? region?.trim().toLowerCase();
          if (chosen === undefined || where === undefined || !isRegion(where)) {
            return yield* refused(
              "site",
              `Say which ${given.site?.region ?? "region"} to use, such as us-east-1.`
            );
          }
          const { app_name: appName, sign_in_minutes: minutes } =
            yield* settings.get;
          const device = yield* center
            .start({
              clientName: appName,
              region: where,
              scopes: given.auth.scopes,
              startUrl: `https://${chosen}/start`,
            })
            .pipe(
              Effect.tapError((failure) =>
                Effect.logWarning(
                  `device sign-in not started: ${failure.reason}`
                )
              ),
              Effect.mapError(() =>
                refused(
                  "service",
                  `AWS did not start the sign-in for ${chosen} in ${where}. Check both and try again.`
                )
              )
            );
          const id = crypto.randomUUID();
          const attempt: Attempt = {
            // Kept a while past AWS's limit, so a finished one can still be shown.
            expiresAt:
              at + Math.max(minutes * 60, device.expiresInSeconds) * 1000,
            state: {
              _tag: "Waiting",
              code: device.userCode,
              link: device.link,
              name: given.name,
            },
          };
          attempts.set(id, attempt);
          yield* wait(attempt, given, account, chosen, where, device).pipe(
            Effect.provideContext(env),
            Effect.forkIn(scope)
          );
          return id;
        }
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

/** What the person is told when a sign-in did not finish; the log gets no more than the kind. */
const reasonOf = (
  service: CenterService,
  failure: {
    readonly _tag: string;
    readonly reason?: string;
    readonly code?: string;
  }
): string => {
  if (failure._tag === "TimeoutError") {
    return `The code ran out before it was approved at AWS. Start ${service.name}'s sign-in again.`;
  }
  if (failure._tag === "SignInFailed") {
    return failure.reason ?? "The sign-in could not be saved.";
  }
  return failure._tag === "OAuthRejected" && failure.code === "access_denied"
    ? `${service.name} was not connected, because access was declined at AWS.`
    : `AWS did not finish the sign-in. Start ${service.name}'s sign-in again.`;
};
