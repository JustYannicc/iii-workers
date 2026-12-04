// A sign-in from the click to the saved account: the link to the service's consent page, and what
// happens when the service sends the browser back.
import { Clock, Context, Effect, Layer, Option } from "effect";
import type { Redacted } from "effect";
import type { HttpClient } from "effect/http";
import * as oauth4webapi from "oauth4webapi";

import {
  accountsOf,
  Announce,
  now,
  originOf,
  publicUrl,
  saveAccount,
  setDefault,
  signInUrl,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { identityOf, send } from "./api.ts";
import { SignInFailed } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { OAuth } from "./oauth.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";

/** A sign-in someone started and has not finished. Lives in memory: a restart means clicking again. */
interface Attempt {
  readonly service: Service;
  readonly account: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly verifier: string;
  readonly expiresAt: number;
}

export interface Finished {
  readonly service: Service;
  readonly record: AccountRecord;
}

/** Sign-ins in progress at once. Past this, starting another is refused until some run out. */
const MOST_ATTEMPTS = 200;

type FinishEnv = AccountsEnv | CurrentSettings | HttpClient.HttpClient;

export interface SignInsShape {
  /** Start a sign-in and return the address of the service's consent page. */
  readonly begin: (
    service: Service,
    account: string
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Finish the sign-in the service sent the browser back for. */
  readonly finish: (
    params: Readonly<Record<string, string>>
  ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
}

export class SignIns extends Context.Service<SignIns, SignInsShape>()(
  "signalbox-connect/SignIns"
) {}

export const signInsLive: Layer.Layer<SignIns, never, OAuth | Credentials> =
  Layer.effect(
    SignIns,
    Effect.gen(function* signIns() {
      const oauth = yield* OAuth;
      const credentials = yield* Credentials;
      const attempts = new Map<string, Attempt>();
      // Sign-ins that finished, kept until their window closes, so reloading the page the
      // service sent the browser back to shows the same result instead of "already used".
      const finished = new Map<
        string,
        { readonly result: Finished; readonly until: number }
      >();

      const tidy = (at: number) => {
        for (const [state, attempt] of attempts) {
          if (attempt.expiresAt <= at) {
            attempts.delete(state);
          }
        }
        for (const [state, done] of finished) {
          if (done.until <= at) {
            finished.delete(state);
          }
        }
      };

      const whoIs = Effect.fnUntraced(function* whoIs(
        service: Service,
        accessToken: Redacted.Redacted
      ) {
        const refused = (detail: string) =>
          new SignInFailed({
            kind: "service",
            reason: `${service.name} accepted the sign-in but would not say who signed in (${detail}). Nothing was saved.`,
          });
        const response = yield* send(service, accessToken, {
          method: "GET",
          path: service.identity.path,
        }).pipe(Effect.mapError(() => refused("no answer")));
        const identity = identityOf(service, response.body);
        if (response.status !== 200 || identity === undefined) {
          return yield* refused(`HTTP ${response.status}`);
        }
        return identity;
      });

      return SignIns.of({
        begin: Effect.fn("signIn.begin")(function* begin(service, account) {
          const at = yield* Clock.currentTimeMillis;
          tidy(at);
          if (attempts.size >= MOST_ATTEMPTS) {
            return yield* new SignInFailed({
              kind: "busy",
              reason:
                "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
            });
          }
          const { app_name: appName, sign_in_minutes: minutes } =
            yield* settings.get;
          const redirectUri = `${yield* publicUrl}/connect/callback`;
          const state = oauth4webapi.generateRandomState();
          const verifier = oauth4webapi.generateRandomCodeVerifier();
          const { clientId, url } = yield* oauth
            .authorize({ appName, redirectUri, service, state, verifier })
            .pipe(
              Effect.tapError((failure) =>
                Effect.logWarning(`sign-in not started: ${failure.reason}`)
              ),
              Effect.mapError(
                () =>
                  new SignInFailed({
                    kind: "service",
                    reason: `${service.name} could not be reached to start the sign-in. Try again in a moment.`,
                  })
              )
            );
          attempts.set(state, {
            account,
            clientId,
            expiresAt: at + minutes * 60_000,
            redirectUri,
            service,
            verifier,
          });
          return url;
        }),
        finish: Effect.fn("signIn.finish")(function* finish(params) {
          const at = yield* Clock.currentTimeMillis;
          tidy(at);
          const state = params.state ?? "";
          const before = finished.get(state);
          if (before !== undefined) {
            return before.result;
          }
          const attempt = attempts.get(state);
          // One use: whatever happens next, this link cannot finish a sign-in again.
          attempts.delete(state);
          if (attempt === undefined) {
            return yield* new SignInFailed({
              kind: "expired",
              reason:
                "This sign-in took too long or was already finished. Start it again from the accounts page.",
            });
          }
          const { account, service } = attempt;
          const tokens = yield* oauth
            .exchange({
              clientId: attempt.clientId,
              params: new URLSearchParams(params),
              redirectUri: attempt.redirectUri,
              service,
              state,
              verifier: attempt.verifier,
            })
            .pipe(
              Effect.tapError((failure) =>
                Effect.logWarning(`sign-in not finished: ${failure.reason}`)
              ),
              Effect.mapError((failure) =>
                failure._tag === "OAuthRejected" &&
                failure.code === "access_denied"
                  ? new SignInFailed({
                      kind: "declined",
                      reason: `${service.name} was not connected, because access was declined there.`,
                    })
                  : new SignInFailed({
                      kind: "service",
                      reason: `${service.name} did not complete the sign-in. Try again in a moment.`,
                    })
              )
            );
          const identity = yield* whoIs(service, tokens.accessToken);

          const others = yield* accountsOf(service.id);
          const existing = others.find((record) => record.account === account);
          if (existing !== undefined && existing.identity.id !== identity.id) {
            return yield* new SignInFailed({
              kind: "wrong_person",
              reason: `"${account}" is ${existing.identity.name}, but this browser signed in to ${service.name} as ${identity.name}. Sign out of ${service.name} in this browser, then try again and sign in as ${existing.identity.name}.`,
            });
          }
          // A browser still signed in to the first account would connect it a second time
          // under the new name. Two names for one person also share one fate at the service.
          const same = others.find(
            (record) =>
              record.identity.id === identity.id && record.account !== account
          );
          if (same !== undefined) {
            return yield* new SignInFailed({
              kind: "already_connected",
              reason: `${identity.name} is already connected as "${same.account}". To connect a different ${service.name} account, sign out of ${service.name} in this browser first, then try again.`,
            });
          }

          const saved = yield* credentials
            .save(service.id, account, attempt.clientId, tokens)
            .pipe(
              Effect.tapError((failure) =>
                Effect.logError(`sign-in not saved: ${failure.reason}`)
              ),
              Effect.mapError(
                () =>
                  new SignInFailed({
                    kind: "store",
                    reason:
                      "The sign-in worked but could not be saved here. Try again in a moment.",
                  })
              )
            );
          const signedInAt = yield* now;
          const record: AccountRecord = {
            account,
            checked_at: signedInAt,
            client_id: attempt.clientId,
            connected_at: existing?.connected_at ?? signedInAt,
            ...saved,
            identity,
            origin: originOf(service.api.base_url),
            renewed_at: signedInAt,
            scopes: Option.getOrElse(tokens.scopes, () => service.auth.scopes),
            service: service.id,
            status: "connected",
          };
          yield* saveAccount(record);
          // The first account of a service is its default until someone chooses another.
          if (others.length === 0) {
            yield* setDefault(service.id, account);
          }
          yield* (yield* Announce).send({
            account,
            at: signedInAt,
            message: `${service.name} (${account}) is connected.`,
            service: service.id,
            sign_in_url: signInUrl(yield* publicUrl, service.id, account),
            status: "connected",
          });
          const result = { record, service };
          finished.set(state, { result, until: attempt.expiresAt });
          return result;
        }),
      });
    })
  );
