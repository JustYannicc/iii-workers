// A sign-in from the click to the saved account: the link to the service's consent page, and what
// happens when the service sends the browser back. A sign-in is to a suite: it asks for what
// every service a person turns on needs, and turns on those the person granted.
import { Clock, Context, Effect, Layer, Option } from "effect";
import type { HttpClient } from "effect/http";
import * as oauth4webapi from "oauth4webapi";

import {
  accountIdOf,
  accountsOf,
  announceConnected,
  membersOf,
  namedBy,
  now,
  onOf,
  boundOf,
  pageMarkOf,
  personConflict,
  publicUrl,
  renewalWidens,
  setDefault,
  signedInAt,
  signsInAt,
  signInBinding,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv, Renewed } from "./accounts.ts";
import { identityBinding, whoIs } from "./api.ts";
import { Attempts } from "./attempts.ts";
import type { Progress } from "./attempts.ts";
import { callbackParams, callbackUri } from "./callback.ts";
import { isOAuth } from "./contracts.ts";
import type { OAuthService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { copyPasted } from "./declared-copies.ts";
import { BegunOnPage, closedSuite } from "./declared-gate.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { askedOnly } from "./grant.ts";
import { changedSince, keepSignIn } from "./keep-renewal.ts";
import {
  boundClient,
  clientBinding,
  clientServes,
  clientsOf,
} from "./oauth-clients.ts";
import { OAuth } from "./oauth.ts";
import type { Tokens } from "./oauth.ts";
import { ownPlace } from "./place.ts";
import { reviewExtras } from "./review-scopes.ts";
import { nameOf, say, statusSaid, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { atSite, siteOf } from "./sites.ts";
import { mayStart } from "./start-service.ts";
import { TokenStore } from "./token-store.ts";

/** The services named one after another: `Gmail`, `Gmail and Drive`, `Gmail and Drive and Docs`. */
const namesOf = (services: readonly Service[]): Said => {
  const [first, ...rest] = services;
  if (first === undefined) {
    return say("sign-in.none");
  }
  return rest.length === 0
    ? say("sign-in.one", { service: nameOf(first) })
    : say("sign-in.more", { rest: namesOf(rest), service: nameOf(first) });
};

/** A sign-in someone started and has not finished. Lives in memory: a restart means clicking again. */
interface Attempt {
  readonly progress: Progress;
  /** The service the person clicked; the suite's sign-in is the same for each. */
  readonly service: OAuthService;
  /** Every service the sign-in asked for, of which those granted are turned on. */
  readonly services: readonly OAuthService[];
  readonly scopes: readonly string[];
  readonly account: string;
  /** Whether the name was given rather than made by connect (`named` on a new account). */
  readonly named: boolean;
  readonly clientId: string;
  /**
   * The operator's client it started with, by connect's ref: the exchange uses that client, even
   * when the default changed or the client was edited meanwhile. None for a client the worker
   * registered itself.
   */
  readonly clientRef: string | undefined;
  readonly redirectUri: string;
  readonly verifier: string;
  readonly expiresAt: number;
  /** The account's site, for a service whose address is each account's own. */
  readonly site: string | undefined;
  /** A renewal: it finishes only while the account is still there (finish). */
  readonly renew: boolean;
  /** The account id of the account under the name when it started, if one was. */
  readonly startedOn: string | undefined;
  /**
   * The person confirmed, on connect's own page, that this sign-in's declared copy replaces a key
   * kept where it goes that connect did not write. This attempt's alone: it goes with it.
   */
  readonly replace: boolean;
  /** Whether it began on connect's page: the account it makes carries the page's mark. */
  readonly onPage: boolean;
}

/**
 * Whether a renewal finds its account gone, or any service it would save off, as the account is
 * read just before the sign-in is saved: it was removed, or made again with less, while the
 * consent page was open. Every service the sign-in saves must still be on.
 */
const renewalGone = (attempt: Attempt, existing: AccountRecord | undefined) =>
  attempt.renew &&
  renewalWidens(
    existing,
    attempt.services.map((member) => member.id)
  );

/**
 * Why a sign-in can no longer finish for the account it started on, if it cannot: a renewal finds
 * its account gone or narrowed (renewalGone), or the account under the name is no longer the one
 * it started on (changedSince).
 */
const lostSince = (
  attempt: Attempt,
  existing: AccountRecord | undefined,
  registered: readonly string[]
) => {
  const suite = suiteNameOf(attempt.service);
  if (renewalGone(attempt, existing)) {
    return say("sign-in.renew-widens", { suite });
  }
  // A renewal's grant replaces the account's: one that did not ask for a service the account has
  // on now (another sign-in turned it on meanwhile) would leave it on without its scopes.
  const asked = new Set(attempt.services.map(({ id }) => id));
  const beyond =
    attempt.renew &&
    Object.keys(existing === undefined ? {} : onOf(existing)).some(
      (id) => registered.includes(id) && !asked.has(id)
    );
  return beyond || changedSince(attempt.startedOn, existing)
    ? say(attempt.renew ? "sign-in.renewal-lost" : "sign-in.account-changed", {
        suite,
      })
    : undefined;
};

/**
 * What a renewal renews: the services it asked for, and any the account has on that is no longer
 * registered, which it cannot ask for and which goes off with the account's old grant.
 */
const renewedBy = (
  attempt: Attempt,
  existing: AccountRecord | undefined,
  registered: readonly string[]
): Renewed => ({
  services: [
    ...new Set([
      ...attempt.services.map(({ id }) => id),
      ...Object.keys(existing === undefined ? {} : onOf(existing)).filter(
        (id) => !registered.includes(id)
      ),
    ]),
  ],
});

export interface Finished {
  readonly service: Service;
  readonly record: AccountRecord;
  /** Services the person asked for but did not grant what they need. */
  readonly withheld: readonly string[];
  /** The sign-in had already finished: this is its result again, and nothing was done now. */
  readonly again?: true;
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

/** A sign-in started: its consent page, the state that finishes it, and when it runs out. */
export interface Started {
  readonly attempt: string;
  readonly url: string;
  readonly state: string;
  /** Epoch ms: past it, the callback is refused as expired and the attempt is forgotten. */
  readonly expiresAt: number;
}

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
    site?: string,
    /** Whether the name was given rather than made by connect (`named` on a new account). */
    named?: boolean,
    /** A renewal: the account and only what it has on, refused for anything else (start). */
    renew?: boolean,
    /** The person confirmed replacing a key kept elsewhere for the declared copy (Attempt). */
    replace?: boolean,
    /** The operator's client to sign in with, by connect's ref (start). */
    clientRef?: string
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /**
   * `begin`, answering also the sign-in's `state` and when it runs out (epoch ms), for a sign-in
   * whose consent page opens somewhere connect looks after (iii's browser) rather than a link.
   */
  readonly start: (
    service: Service,
    account: string,
    turnOn?: readonly string[],
    site?: string,
    named?: boolean,
    /**
     * The address the service sends the person back to, checked by the caller once and used for
     * everything else it does with the sign-in. Left out, connect's public address now.
     */
    base?: string,
    /**
     * A renewal ("sign in again"): the account exists and `service`, and anything in `turnOn`,
     * is already on for it. Anything else is refused, so a renewal never asks for more than the
     * account holds, whatever its caller sent.
     */
    renew?: boolean,
    /** The person confirmed replacing a key kept elsewhere for the declared copy (Attempt). */
    replace?: boolean,
    /**
     * The operator's client to sign in with, by connect's ref. Left out, an existing account signs
     * in with the client it is bound to, refused when that client is gone, and a new one with the
     * suite's default client.
     */
    clientRef?: string
  ) => Effect.Effect<Started, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Forget a sign-in that was started and will not be finished: its consent page never opened. */
  readonly forget: (state: string) => Effect.Effect<void>;
  /** Finish the sign-in the service sent the browser back for. */
  readonly finish: (
    params: Readonly<Record<string, string>>
  ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
}

export class SignIns extends Context.Service<SignIns, SignInsShape>()(
  "connect/SignIns"
) {}

/** A fresh sign-in keeps the account's client while it serves the current address.
 * After a move the new address has its own default. An explicit choice never falls back. */
const clientToStart = Effect.fnUntraced(function* clientToStart(
  service: OAuthService,
  existing: AccountRecord | undefined,
  given: string | undefined
) {
  if (given !== undefined || existing === undefined) {
    return given;
  }
  const at = signedInAt(service);
  const bound = boundClient(yield* clientsOf(suiteOf(service)), existing, at);
  if (bound._tag === "missing") {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.bound-client-gone", { suite: suiteNameOf(service) })
    );
  }
  return bound._tag === "client" && clientServes(bound.client, at)
    ? bound.client.client_ref
    : undefined;
});

/** What signing in needs: the OAuth server, the credentials, and the store a declared copy goes to. */
type SignInsNeed = Attempts | OAuth | Credentials | TokenStore;

export const signInsLive: Layer.Layer<SignIns, never, SignInsNeed> =
  Layer.effect(
    SignIns,
    Effect.gen(function* signIns() {
      const oauth = yield* OAuth;
      const credentials = yield* Credentials;
      const store = yield* TokenStore;
      const states = yield* Attempts;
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
        tokens: Tokens,
        clientId: string
      ) {
        const refused = (detail: Said) =>
          signInFailed(
            "service",
            say("sign-in.no-identity", { detail, service: nameOf(service) })
          );
        if (service.identity?.from === "withings") {
          return tokens.identity ?? (yield* refused(say("sign-in.no-answer")));
        }
        if (service.identity?.from === "id_token") {
          return (
            tokens.identity ?? (yield* refused(say("sign-in.invalid-id-token")))
          );
        }
        const answer = yield* whoIs(service, tokens.accessToken, clientId).pipe(
          Effect.mapError(() => refused(say("sign-in.no-answer")))
        );
        if (Option.isNone(answer)) {
          return yield* refused(say("sign-in.no-way-to-ask"));
        }
        const { identity, status } = answer.value;
        return identity ?? (yield* refused(statusSaid(status)));
      });

      const start = Effect.fn("signIn.start")(function* start(
        given: Service,
        account: string,
        turnOn?: readonly string[],
        site?: string,
        givenNamed?: boolean,
        base?: string,
        renew?: boolean,
        replace?: boolean,
        givenClient?: string
      ) {
        yield* mayStart(given);
        const named = givenNamed === true;
        if (!isOAuth(given)) {
          return yield* signInFailed(
            "not_set_up",
            say("sign-in.takes-key", { service: nameOf(given) })
          );
        }
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* signInFailed("busy", say("sign-in.busy"));
        }
        // What the account has on stays on: a sign-in that asked for less would take it away.
        const suite = suiteOf(given);
        // A suite a declaration closed signs in only from connect's page, whichever of its
        // services this names, turns on or already has on: every path to an attempt meets this.
        if (
          (yield* closedSuite(suite)) !== undefined &&
          !(yield* BegunOnPage)
        ) {
          return yield* signInFailed(
            "not_set_up",
            say("declared.start-in-console", { service: nameOf(given) })
          );
        }
        const existing = (yield* accountsOf(suite)).find(
          (record) => record.account === account
        );
        const chosen = yield* siteOf(
          given,
          account,
          existing,
          site,
          yield* ownPlace
        );
        const service = atSite(given, chosen);
        // Only services explicitly requested must allow a start. A member already on
        // still needs its scopes in the replacement grant, even when it cannot start.
        const explicit = [service.id, ...(turnOn ?? [])];
        const wanted = new Set([
          ...explicit,
          ...Object.keys(existing === undefined ? {} : onOf(existing)),
        ]);
        const asked = [service];
        for (const member of yield* membersOf(suite)) {
          if (wanted.has(member.id) && isOAuth(member)) {
            if (explicit.includes(member.id)) {
              yield* mayStart(member);
            }
            if (member.id !== service.id) {
              asked.push(atSite(member, chosen));
            }
          }
        }
        if (renew === true && renewalWidens(existing, explicit)) {
          return yield* signInFailed(
            "not_set_up",
            say("sign-in.renew-widens", { suite: suiteNameOf(service) })
          );
        }
        const clientRef = yield* clientToStart(service, existing, givenClient);
        // Only a start that can go ahead gives an old account its id.
        const startedOn =
          existing === undefined ? undefined : yield* accountIdOf(existing);
        const scopes = union(asked.map((member) => member.auth.scopes));
        const { app_name: appName, sign_in_minutes: minutes } =
          yield* settings.get;
        const redirectUri = callbackUri(base ?? (yield* publicUrl));
        const state = oauth4webapi.generateRandomState();
        const verifier = oauth4webapi.generateRandomCodeVerifier();
        const started = yield* oauth
          .authorize({
            appName,
            redirectUri,
            scopes,
            service,
            state,
            verifier,
            clientRef,
          })
          .pipe(
            Effect.tapError((failure) =>
              Effect.logWarning(
                `sign-in not started: ${failure._tag === "OAuthNotSetUp" ? "no OAuth client" : failure.reason}`
              )
            ),
            Effect.mapError((failure) =>
              failure._tag === "OAuthNotSetUp"
                ? signInFailed(
                    "not_set_up",
                    say(
                      failure.client_ref === undefined
                        ? "sign-in.not-set-up"
                        : "sign-in.client-not-set",
                      { suite: suiteNameOf(service) }
                    )
                  )
                : signInFailed(
                    "service",
                    say("sign-in.not-reached", {
                      suite: suiteNameOf(service),
                    })
                  )
            )
          );
        const expiresAt = at + minutes * 60_000;
        const progress = yield* states.start(given.id, expiresAt);
        attempts.set(state, {
          progress,
          account,
          clientId: started.clientId,
          clientRef: started.clientRef,
          named,
          expiresAt,
          redirectUri,
          scopes,
          service,
          services: asked,
          renew: renew === true,
          replace: replace === true,
          onPage: yield* BegunOnPage,
          site: chosen,
          startedOn,
          verifier,
        });
        const begun: Started = {
          attempt: progress.id,
          expiresAt,
          state,
          url: started.url,
        };
        return begun;
      });

      const complete = Effect.fnUntraced(function* complete(
        attempt: Attempt,
        state: string,
        params: Readonly<Record<string, string>>
      ) {
        const { account, service } = attempt;
        const tokens = yield* oauth
          .exchange({
            clientId: attempt.clientId,
            clientRef: attempt.clientRef,
            params: callbackParams(params),
            redirectUri: attempt.redirectUri,
            service,
            state,
            verifier: attempt.verifier,
          })
          .pipe(
            Effect.tapError((failure) =>
              Effect.logWarning(`sign-in not finished: ${failure.reason}`)
            ),
            Effect.mapError((failure) => {
              const suite = suiteNameOf(service);
              if (failure._tag === "OAuthRejected") {
                if (failure.code === "access_denied") {
                  return signInFailed(
                    "declined",
                    say("sign-in.declined", { suite })
                  );
                }
                if (failure.code === "redirect_uri_mismatch") {
                  return signInFailed(
                    "service",
                    say("sign-in.redirect-mismatch", { suite })
                  );
                }
              }
              return signInFailed(
                "service",
                say("sign-in.not-completed", { suite })
              );
            })
          );
        // A person may grant less than was asked; a service turns on only with all it needs.
        // What the answer says was granted is kept only where it was asked for.
        const granted = Option.match(tokens.scopes, {
          onNone: () => attempt.scopes,
          onSome: (said) => askedOnly(said, attempt.scopes),
        });
        const on = attempt.services.filter((member) => grants(member, granted));
        const left = attempt.services.filter((member) => !on.includes(member));
        const withheld = left.map((member) => member.name);
        const [first] = on;
        if (first === undefined) {
          return yield* signInFailed(
            "declined",
            say("sign-in.withheld", {
              need: say(left.length === 1 ? "sign-in.needs" : "sign-in.need"),
              services: namesOf(left),
              suite: suiteNameOf(service),
            })
          );
        }
        const identity = yield* whoSignedIn(first, tokens, attempt.clientId);

        const suite = suiteOf(service);
        const others = yield* accountsOf(suite);
        const existing = others.find((record) => record.account === account);
        // A renewal of an account removed while its consent page was open makes none again.
        const registered = (yield* membersOf(suite)).map(({ id }) => id);
        const lost = lostSince(attempt, existing, registered);
        if (lost !== undefined) {
          return yield* signInFailed("expired", lost);
        }
        // A browser still signed in to the first account would connect it a second time
        // under the new name. Two names for one person also share one fate at the service.
        // Another sign-in for this name may have finished at another site meanwhile.
        if (existing !== undefined && existing.site !== attempt.site) {
          // Neither the site nor the person's label is said: only that it is another address.
          return yield* signInFailed("site", say("sign-in.other-site"));
        }
        const conflict = personConflict(
          others,
          account,
          identity.id,
          attempt.site
        );
        if (conflict?.kind === "wrong_person") {
          // No identity and no label is said: either may be the service's own words.
          return yield* signInFailed(
            "wrong_person",
            say("sign-in.wrong-person", { suite: suiteNameOf(service) })
          );
        }
        if (conflict?.kind === "already_connected") {
          return yield* signInFailed(
            "already_connected",
            say("sign-in.already-connected", {
              suite: suiteNameOf(service),
            })
          );
        }

        const accountId = yield* accountIdOf(existing);
        const { expiry: saved, written } = yield* credentials
          .save(
            suite,
            account,
            attempt.clientId,
            { ...tokens, scopes: tokens.scopes.pipe(Option.as(granted)) },
            service.auth.rotating_refresh_tokens !== true,
            {
              accountId,
              existed: existing !== undefined,
              extras: yield* reviewExtras(suite, tokens.scopes, granted),
              oauth: {
                address: signsInAt(service.auth),
                clientRef: attempt.clientRef,
              },
            }
          )
          .pipe(
            Effect.tapError((failure) =>
              Effect.logError(`sign-in not saved: ${failure.reason}`)
            ),
            Effect.mapError(() =>
              signInFailed("store", say("sign-in.not-saved"))
            )
          );
        const connectedNow = yield* now;
        const record: AccountRecord = {
          account,
          account_id: accountId,
          checked_at: connectedNow,
          client_id: attempt.clientId,
          ...clientBinding(attempt.clientRef),
          connected_at: existing?.connected_at ?? connectedNow,
          ...saved,
          identity,
          ...identityBinding(first),
          ...signInBinding(service),
          ...namedBy(existing, attempt.named),
          ...pageMarkOf(attempt.onPage),
          ...(existing?.labels === undefined
            ? {}
            : { labels: existing.labels }),
          // Each service's token goes only to the address it was turned on for.
          on: Object.fromEntries(
            on.map((member) => [member.id, boundOf(member)])
          ),
          renewed_at: connectedNow,
          scopes: granted,
          service: suite,
          ...(attempt.site === undefined ? {} : { site: attempt.site }),
          status: "connected",
        };
        // A renewal goes in only while the account is still the one it was checked against.
        yield* keepSignIn(
          {
            existing,
            grants: credentials,
            lostAs: "expired",
            renew: attempt.renew,
            renewed: renewedBy(attempt, existing, registered),
            service,
            written,
          },
          record
        );
        // The first account of a suite is its default until someone chooses another.
        if (others.length === 0) {
          yield* setDefault(suite, account);
        }
        // A declared service's copy, now: over a key kept elsewhere only with this attempt's
        // own consent. The sign-in stands whatever the copy comes to; the row says so.
        yield* copyPasted(service, record, attempt.replace).pipe(
          Effect.provideService(TokenStore, store),
          Effect.provideService(Credentials, credentials),
          Effect.catchCause((cause) =>
            Effect.logWarning("its declared copy was not written", cause)
          )
        );
        yield* announceConnected(
          suiteName(service),
          record,
          connectedNow,
          suite === service.id
            ? ""
            : ` for ${on.map((member) => member.name).join(", ")}`
        );
        const result = { record, service, withheld };
        finished.set(state, { result, until: attempt.expiresAt });
        return result;
      });

      return SignIns.of({
        begin: (
          given,
          account,
          turnOn,
          site,
          named,
          renew,
          replace,
          clientRef
        ) =>
          start(
            given,
            account,
            turnOn,
            site,
            named,
            undefined,
            renew,
            replace,
            clientRef
          ).pipe(Effect.map((started) => started.url)),
        forget: (state) =>
          Effect.sync(() => {
            attempts.delete(state);
          }),
        start,
        finish: Effect.fn("signIn.finish")(function* finish(params) {
          const at = yield* Clock.currentTimeMillis;
          tidy(at);
          const state = params.state ?? "";
          const before = finished.get(state);
          if (before !== undefined) {
            const again: Finished = { ...before.result, again: true };
            return again;
          }
          const attempt = attempts.get(state);
          // One use: whatever happens next, this link cannot finish a sign-in again.
          attempts.delete(state);
          if (attempt === undefined) {
            return yield* signInFailed("expired", say("sign-in.expired"));
          }
          return yield* complete(attempt, state, params).pipe(
            Effect.tapError((error) =>
              attempt.progress.failed(fromSaid(error))
            ),
            Effect.tap(({ record }) => attempt.progress.done(record.account))
          );
        }),
      });
    })
  );
