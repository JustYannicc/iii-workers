// A sign-in from the click to the saved account: the link to the service's consent page, and what
// happens when the service sends the browser back. A sign-in is to a suite: it asks for what
// every service a person turns on needs, and turns on those the person granted.
import { Clock, Context, Effect, Layer, Option } from "effect";
import type { Redacted } from "effect";
import type { HttpClient } from "effect/http";
import * as oauth4webapi from "oauth4webapi";

import {
  accountsOf,
  announceConnected,
  membersOf,
  now,
  onOf,
  personConflict,
  originOf,
  publicUrl,
  saveAccount,
  setDefault,
  signInBinding,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { identityBinding, whoIs } from "./api.ts";
import { isOAuth, SignInFailed } from "./contracts.ts";
import type { OAuthService, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { OAuth } from "./oauth.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { atSite, siteOf, tailnetOf } from "./sites.ts";

/** A sign-in someone started and has not finished. Lives in memory: a restart means clicking again. */
interface Attempt {
  /** The service the person clicked; the suite's sign-in is the same for each. */
  readonly service: OAuthService;
  /** Every service the sign-in asked for, of which those granted are turned on. */
  readonly services: readonly OAuthService[];
  readonly scopes: readonly string[];
  readonly account: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly verifier: string;
  readonly expiresAt: number;
  /** The account's site, for a service whose address is each account's own. */
  readonly site: string | undefined;
}

export interface Finished {
  readonly service: Service;
  readonly record: AccountRecord;
  /** Services the person asked for but did not grant what they need. */
  readonly withheld: readonly string[];
}

const union = (lists: readonly (readonly string[])[]): string[] => [
  ...new Set(lists.flat()),
];

/** Whether everything a service needs was granted. */
const grants = (service: OAuthService, granted: readonly string[]) =>
  service.auth.scopes.every((scope) => granted.includes(scope));

/** Sign-ins in progress at once. Past this, starting another is refused until some run out. */
const MOST_ATTEMPTS = 200;

type FinishEnv = AccountsEnv | CurrentSettings | HttpClient.HttpClient;

export interface SignInsShape {
  /**
   * Start a sign-in and return the address of the consent page. It asks for what `service`,
   * the services named in `turnOn` and those the account already has on need.
   */
  readonly begin: (
    service: Service,
    account: string,
    turnOn?: readonly string[],
    /** For a service whose address is each account's own: a new account's site. */
    site?: string
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Finish the sign-in the service sent the browser back for. */
  readonly finish: (
    params: Readonly<Record<string, string>>
  ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
}

export class SignIns extends Context.Service<SignIns, SignInsShape>()(
  "connect/SignIns"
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

      const whoSignedIn = Effect.fnUntraced(function* whoSignedIn(
        service: Service,
        accessToken: Redacted.Redacted,
        clientId: string
      ) {
        const refused = (detail: string) =>
          new SignInFailed({
            kind: "service",
            reason: `${service.name} accepted the sign-in but would not say who signed in (${detail}). Nothing was saved.`,
          });
        const answer = yield* whoIs(service, accessToken, clientId).pipe(
          Effect.mapError(() => refused("no answer"))
        );
        if (Option.isNone(answer)) {
          return yield* refused("it has no way to ask");
        }
        const { identity, status } = answer.value;
        return identity ?? (yield* refused(`HTTP ${status}`));
      });

      return SignIns.of({
        begin: Effect.fn("signIn.begin")(
          function* begin(given, account, turnOn, site) {
            if (!isOAuth(given)) {
              return yield* new SignInFailed({
                kind: "not_set_up",
                reason: `${given.name} takes a key rather than a sign-in. Pick its key on the accounts page.`,
              });
            }
            const at = yield* Clock.currentTimeMillis;
            tidy(at);
            if (attempts.size >= MOST_ATTEMPTS) {
              return yield* new SignInFailed({
                kind: "busy",
                reason:
                  "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
              });
            }
            // What the account has on stays on: a sign-in that asked for less would take it away.
            const suite = suiteOf(given);
            const existing = (yield* accountsOf(suite)).find(
              (record) => record.account === account
            );
            const chosen = yield* siteOf(
              given,
              account,
              existing,
              site,
              tailnetOf(yield* publicUrl)
            );
            const service = atSite(given, chosen);
            const wanted = new Set([
              service.id,
              ...(turnOn ?? []),
              ...Object.keys(existing === undefined ? {} : onOf(existing)),
            ]);
            const members = (yield* membersOf(suite))
              .map((member) => atSite(member, chosen))
              .filter(
                (member): member is OAuthService =>
                  wanted.has(member.id) && isOAuth(member)
              );
            // The service itself, even when the description given has not been registered yet.
            const asked = [
              service,
              ...members.filter((member) => member.id !== service.id),
            ];
            const scopes = union(asked.map((member) => member.auth.scopes));
            const { app_name: appName, sign_in_minutes: minutes } =
              yield* settings.get;
            const redirectUri = `${yield* publicUrl}/connect/callback`;
            const state = oauth4webapi.generateRandomState();
            const verifier = oauth4webapi.generateRandomCodeVerifier();
            const { clientId, url } = yield* oauth
              .authorize({
                appName,
                redirectUri,
                scopes,
                service,
                state,
                verifier,
              })
              .pipe(
                Effect.tapError((failure) =>
                  Effect.logWarning(
                    `sign-in not started: ${failure._tag === "OAuthNotSetUp" ? "no OAuth client" : failure.reason}`
                  )
                ),
                Effect.mapError((failure) =>
                  failure._tag === "OAuthNotSetUp"
                    ? new SignInFailed({
                        kind: "not_set_up",
                        reason: `Nobody can sign in to ${suiteName(service)} here yet. Whoever runs this engine has to set up its OAuth app once; the README of connect says how.`,
                      })
                    : new SignInFailed({
                        kind: "service",
                        reason: `${suiteName(service)} could not be reached to start the sign-in. Try again in a moment.`,
                      })
                )
              );
            attempts.set(state, {
              account,
              clientId,
              expiresAt: at + minutes * 60_000,
              redirectUri,
              scopes,
              service,
              services: asked,
              site: chosen,
              verifier,
            });
            return url;
          }
        ),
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
                      reason: `${suiteName(service)} was not connected, because access was declined there.`,
                    })
                  : new SignInFailed({
                      kind: "service",
                      reason: `${suiteName(service)} did not complete the sign-in. Try again in a moment.`,
                    })
              )
            );
          // A person may grant less than was asked; a service turns on only with all it needs.
          const granted = Option.getOrElse(tokens.scopes, () => attempt.scopes);
          const on = attempt.services.filter((member) =>
            grants(member, granted)
          );
          const withheld = attempt.services
            .filter((member) => !on.includes(member))
            .map((member) => member.name);
          const [first] = on;
          if (first === undefined) {
            return yield* new SignInFailed({
              kind: "declined",
              reason: `${suiteName(service)} was not connected: it was not given the access ${withheld.join(" and ")} need${withheld.length === 1 ? "s" : ""}. Try again and allow it.`,
            });
          }
          const identity = yield* whoSignedIn(
            first,
            tokens.accessToken,
            attempt.clientId
          );

          const suite = suiteOf(service);
          const name = suiteName(service);
          const others = yield* accountsOf(suite);
          const existing = others.find((record) => record.account === account);
          // A browser still signed in to the first account would connect it a second time
          // under the new name. Two names for one person also share one fate at the service.
          // Another sign-in for this name may have finished at another site meanwhile.
          if (existing !== undefined && existing.site !== attempt.site) {
            return yield* new SignInFailed({
              kind: "site",
              reason: `"${account}" is connected to ${existing.site ?? "another address"} now. Give this one a name of its own.`,
            });
          }
          const conflict = personConflict(
            others,
            account,
            identity.id,
            attempt.site
          );
          if (conflict?.kind === "wrong_person") {
            return yield* new SignInFailed({
              kind: "wrong_person",
              reason: `"${account}" is ${conflict.record.identity.name}, but this browser signed in to ${name} as ${identity.name}. Sign out of ${name} in this browser, then try again and sign in as ${conflict.record.identity.name}.`,
            });
          }
          if (conflict?.kind === "already_connected") {
            return yield* new SignInFailed({
              kind: "already_connected",
              reason: `${identity.name} is already connected as "${conflict.record.account}". To connect a different ${name} account, sign out of ${name} in this browser first, then try again.`,
            });
          }

          const saved = yield* credentials
            .save(
              suite,
              account,
              attempt.clientId,
              tokens,
              service.auth.rotating_refresh_tokens !== true
            )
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
          const connectedNow = yield* now;
          const record: AccountRecord = {
            account,
            checked_at: connectedNow,
            client_id: attempt.clientId,
            connected_at: existing?.connected_at ?? connectedNow,
            ...saved,
            identity,
            ...identityBinding(first),
            ...signInBinding(service),
            ...(existing?.labels === undefined
              ? {}
              : { labels: existing.labels }),
            // Each service's token goes only to the address it was turned on for.
            on: Object.fromEntries(
              on.map((member) => [member.id, originOf(member.api.base_url)])
            ),
            renewed_at: connectedNow,
            scopes: granted,
            service: suite,
            ...(attempt.site === undefined ? {} : { site: attempt.site }),
            status: "connected",
          };
          yield* saveAccount(record);
          // The first account of a suite is its default until someone chooses another.
          if (others.length === 0) {
            yield* setDefault(suite, account);
          }
          yield* announceConnected(
            name,
            record,
            connectedNow,
            suite === service.id
              ? ""
              : ` for ${on.map((member) => member.name).join(", ")}`
          );
          const result = { record, service, withheld };
          finished.set(state, { result, until: attempt.expiresAt });
          return result;
        }),
      });
    })
  );
