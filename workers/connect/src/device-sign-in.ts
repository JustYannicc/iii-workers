// A sign-in through AWS IAM Identity Center, from the form to the saved account. Connect starts a
// device authorization for the account's access portal, shows the person AWS's link and code,
// and asks AWS for the token in the background at the pace AWS sets until the person approves,
// declines or runs out of time. One sign-in per access portal: its start URL names the account.
import { Cause, Clock, Context, Effect, Layer, Redacted } from "effect";
import type { Context as ContextType } from "effect";

import {
  accountIdOf,
  accountsOf,
  announceConnected,
  namedBy,
  now,
  boundOf,
  personConflict,
  renewalWidens,
  setDefault,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { isRegion } from "./addresses.ts";
import { oneInApp } from "./app-lock.ts";
import { Attempts } from "./attempts.ts";
import type { Progress } from "./attempts.ts";
import { isCenter } from "./contracts.ts";
import type { CenterService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { regionOfHost, startUrlOf } from "./identity-center-portal.ts";
import { IdentityCenter } from "./identity-center.ts";
import type { Device } from "./identity-center.ts";
import { accountStartedOn, changedSince, keepSignIn } from "./keep-renewal.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import type { Tokens } from "./oauth.ts";
import { ownPlace } from "./place.ts";
import type { Saying } from "./said-spec.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { Roles } from "./signed.ts";
import { atSite, siteOf } from "./sites.ts";
import { mayStart } from "./start-service.ts";

type PollFailure = OAuthRejected | OAuthUnavailable;

/** Where a device sign-in is: waiting for the person, finished, or given up. */
export type DeviceState =
  | {
      readonly _tag: "Waiting";
      readonly name: string;
      readonly code: string;
      readonly expiresAt: number;
      readonly link: string;
    }
  | {
      readonly _tag: "Done";
      readonly name: string;
      readonly record: AccountRecord;
    }
  | {
      readonly _tag: "Failed";
      readonly name: string;
      readonly reason: string;
      readonly expired: boolean;
    };

interface Attempt {
  readonly progress: Progress;
  readonly service: string;
  forgetAt: number;
  /** AWS handed over the tokens: the code's deadline no longer ends it, only the save does. */
  approved: boolean;
  /** A renewal: it saves only while the account is still there with this service on (save). */
  readonly renew: boolean;
  /** The account id of the account under the name when it started, if one was. */
  readonly startedOn: string | undefined;
  state: DeviceState;
}

/** Device sign-ins in progress at once. */
const MOST_ATTEMPTS = 50;
/** How much longer to wait between asks when AWS says slow_down, as RFC 8628 says. */
const SLOWER_SECONDS = 5;
/** How long the result of an approved sign-in is kept at least, from the end of its save. */
const RESULT_KEPT_MS = 10 * 60_000;

export interface DeviceSignInsCalls {
  /** Start a sign-in and return its id, to read its state by. */
  readonly begin: (
    service: Service,
    account: string,
    site: string | undefined,
    region: string | undefined,
    /** Whether the name was given rather than made by connect (`named` on a new account). */
    named?: boolean,
    /** A renewal of the account: it makes none and turns on nothing (save). */
    renew?: boolean
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Where a sign-in is, or none when it is unknown or long finished. */
  readonly state: (
    id: string,
    service?: string
  ) => Effect.Effect<DeviceState | undefined>;
}

export class DeviceSignIns extends Context.Service<
  DeviceSignIns,
  DeviceSignInsCalls
>()("connect/DeviceSignIns") {}

const refused = signInFailed;

/**
 * Why a sign-in did not start, for the person: what they entered is named only when AWS refused
 * it or its region could not be reached, and neither value is repeated.
 */
const notStarted = (failure: PollFailure): Said => {
  if (failure._tag === "OAuthRejected") {
    return say("device-sign-in.not-started");
  }
  const id = failure.said?.id;
  if (id === "check.offline") {
    return say("check.offline");
  }
  if (id === "identity-center.not-answered") {
    return say("device-sign-in.not-reached");
  }
  if (id === "identity-center.request-refused") {
    return say("device-sign-in.request-refused");
  }
  // The rest are a link, a code or an answer connect could not use.
  return id === "identity-center.answered"
    ? say("device-sign-in.aws-trouble")
    : say("device-sign-in.not-recognised");
};

const codeExpired = (service: CenterService) =>
  say("device-sign-in.expired", { service: nameOf(service) });

export const deviceSignInsLive: Layer.Layer<
  DeviceSignIns,
  never,
  | Attempts
  | Credentials
  | IdentityCenter
  | Roles
  | AccountsEnv
  | CurrentSettings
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
    const states = yield* Attempts;
    const attempts = new Map<string, Attempt>();

    const tidy = (at: number) => {
      for (const [id, attempt] of attempts) {
        if (attempt.forgetAt <= at) {
          attempts.delete(id);
        }
      }
    };

    /** Save the account the person just approved, as an OAuth sign-in's is saved. */
    const save = Effect.fnUntraced(function* save(
      service: CenterService,
      account: string,
      named: boolean,
      site: string,
      region: string,
      device: Device,
      tokens: Tokens,
      renew: boolean,
      /** The account id of the account under the name when it started, if one was. */
      startedOn: string | undefined
    ) {
      // The account's identity: https://<portal>/start for every form, as it always was, so an
      // account saved before regional start URLs were read renews and conflicts as before. Only
      // the device authorization starts with the start URL in its own form (begin).
      const startUrl = `https://${site}/start`;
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
        // A renewal keeps to what the account has on, and needs the account: it may have been
        // removed while the code waited.
        if (renew && renewalWidens(existing, [service.id])) {
          return yield* refused(
            "not_set_up",
            say("sign-in.renew-widens", { suite: suiteNameOf(service) })
          );
        }
        if (existing !== undefined && existing.site !== site) {
          return yield* refused(
            "site",
            // Neither the site nor the person's label is said: only that it is another address.
            say("device-sign-in.other-site")
          );
        }
        const conflict = personConflict(others, account, startUrl, site);
        if (conflict !== undefined) {
          return yield* refused(
            "already_connected",
            say("device-sign-in.already-connected")
          );
        }
        const accountId = yield* accountIdOf(existing);
        const { expiry: saved, written } = yield* credentials
          .save(service.id, account, device.client.id, tokens, true, {
            accountId,
            existed: existing !== undefined,
            extras: {
              client_expires_at: device.client.expiresAt,
              client_secret: Redacted.value(device.client.secret),
            },
          })
          .pipe(
            Effect.mapError(() =>
              refused("store", say("device-sign-in.not-saved"))
            )
          );
        const at = yield* now;
        const fresh: AccountRecord = {
          account,
          account_id: accountId,
          checked_at: at,
          client_id: device.client.id,
          began_at: at,
          connected_at: existing?.connected_at ?? at,
          ...saved,
          identity: { id: startUrl, name: site },
          ...namedBy(existing, named),
          on: {
            [service.id]: boundOf(atSite(service, site, region)),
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
      // The account is connected from here on, whatever becomes of its default or the news of it.
      yield* Effect.gen(function* afterwards() {
        if (first) {
          yield* setDefault(service.id, account);
        }
        yield* announceConnected(service.name, saved, savedAt, "");
      }).pipe(
        Effect.catchDefect(() =>
          Effect.logWarning(
            "a device sign-in was saved, but not set as the default or announced"
          )
        )
      );
      return saved;
    });

    /** Ask AWS for the token until the person decides or the code runs out. */
    const wait = (
      attempt: Attempt,
      service: CenterService,
      account: string,
      named: boolean,
      site: string,
      region: string,
      device: Device,
      expiresAt: number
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
        // Only the asking ends with the code: an account approved in time is saved whole.
        const remaining = expiresAt - (yield* Clock.currentTimeMillis);
        if (remaining <= 0) {
          return yield* Effect.fail(new Cause.TimeoutError());
        }
        const tokens = yield* ask(device.intervalSeconds).pipe(
          Effect.timeout(remaining)
        );
        const { forgetAt } = attempt;
        attempt.approved = true;
        attempt.forgetAt = Number.POSITIVE_INFINITY;
        yield* attempt.progress.approved;
        return yield* save(
          service,
          account,
          named,
          site,
          region,
          device,
          tokens,
          attempt.renew,
          attempt.startedOn
        ).pipe(
          // iii's state not answering dies: the person is told, and the sign-in still ends.
          Effect.catchDefect(() =>
            Effect.logWarning("an approved device sign-in was not saved").pipe(
              Effect.andThen(refused("store", say("device-sign-in.not-saved")))
            )
          ),
          Effect.ensuring(
            Effect.gen(function* ended() {
              attempt.forgetAt = Math.max(
                forgetAt,
                (yield* Clock.currentTimeMillis) + RESULT_KEPT_MS
              );
            })
          )
        );
      }).pipe(
        Effect.matchEffect({
          onFailure: (failure) =>
            // The row hears of the end first: whoever then sees it here finds it ended there too.
            Effect.gen(function* failed() {
              const reason = reasonOf(service, failure);
              yield* attempt.progress.failed(reason);
              attempt.state = {
                _tag: "Failed",
                expired:
                  failure._tag === "TimeoutError" ||
                  (failure._tag === "OAuthRejected" &&
                    failure.code === "expired_token"),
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

    return DeviceSignIns.of({
      begin: Effect.fn("deviceSignIn.begin")(function* begin(
        given,
        account,
        site,
        region,
        named = false,
        renew = false
      ) {
        yield* mayStart(given);
        if (!isCenter(given)) {
          return yield* refused(
            "not_set_up",
            say("device-sign-in.not-center", { service: nameOf(given) })
          );
        }
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* refused("busy", say("device-sign-in.busy"));
        }
        const existing = (yield* accountsOf(given.id)).find(
          (record) => record.account === account
        );
        const chosen = yield* siteOf(
          given,
          account,
          existing,
          site,
          yield* ownPlace
        );
        // A dual-stack or IPv4 regional portal names its Region; another typed beside it is refused.
        const inUrl = chosen === undefined ? undefined : regionOfHost(chosen);
        const asked = region?.trim().toLowerCase() ?? "";
        const typed = asked === "" ? undefined : asked;
        if (inUrl !== undefined && typed !== undefined && typed !== inUrl) {
          return yield* refused("site", say("device-sign-in.region-differs"));
        }
        // A regional portal's host is its Region, whatever an account saved before says.
        const where = inUrl ?? existing?.region ?? typed;
        if (chosen === undefined || where === undefined || !isRegion(where)) {
          return yield* refused("site", say("device-sign-in.which-region"));
        }
        const { app_name: appName, sign_in_minutes: minutes } =
          yield* settings.get;
        const device = yield* center
          .start({
            clientName: appName,
            region: where,
            scopes: given.auth.scopes,
            startUrl: startUrlOf(chosen),
          })
          .pipe(
            Effect.tapError((failure) =>
              Effect.logWarning(`device sign-in not started: ${failure.reason}`)
            ),
            Effect.mapError((failure) =>
              refused("service", notStarted(failure))
            )
          );
        const codeAt = yield* Clock.currentTimeMillis;
        const codeExpiresAt = codeAt + device.expiresInSeconds * 1000;
        const expiresAt = Math.min(codeAt + minutes * 60_000, codeExpiresAt);
        const id = crypto.randomUUID();
        // The account it starts on: a consent for it never signs in another made since.
        const startedOn = yield* accountStartedOn(suiteOf(given), account);
        // Keep the result available after the code expires.
        const forgetAt = Math.max(at + minutes * 60_000, codeExpiresAt);
        const attempt: Attempt = {
          approved: false,
          forgetAt,
          progress: yield* states.start(given.id, expiresAt, id, {
            timeout: codeExpired(given),
          }),
          service: given.id,
          startedOn,
          renew,
          state: {
            _tag: "Waiting",
            code: device.userCode,
            expiresAt,
            link: device.link,
            name: given.name,
          },
        };
        attempts.set(id, attempt);
        yield* wait(
          attempt,
          given,
          account,
          named,
          chosen,
          where,
          device,
          expiresAt
        ).pipe(Effect.provideContext(env), Effect.forkIn(scope));
        return id;
      }),
      state: (id, service) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) => {
            tidy(at);
            const attempt = attempts.get(id);
            // The start page keeps its original message for each cause of expiry.
            const over =
              service !== undefined &&
              (attempt?.service !== service ||
                (attempt.state._tag === "Failed" && attempt.state.expired) ||
                (attempt.state._tag === "Waiting" &&
                  !attempt.approved &&
                  attempt.state.expiresAt <= at));
            return over ? undefined : attempt?.state;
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
    readonly said?: Saying | undefined;
    readonly code?: string;
  }
): Said => {
  if (failure._tag === "TimeoutError") {
    return codeExpired(service);
  }
  // A SignInFailed here is one save() raised: said again from the phrase it carries.
  if (failure._tag === "SignInFailed" && failure.said !== undefined) {
    return fromSaid(failure);
  }
  if (failure._tag === "SignInFailed") {
    return say("device-sign-in.store");
  }
  const name = nameOf(service);
  return failure._tag === "OAuthRejected" && failure.code === "access_denied"
    ? say("device-sign-in.declined", { service: name })
    : say("device-sign-in.not-finished", { service: name });
};
