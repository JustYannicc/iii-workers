// A sign-in from the click to the saved account: the link to the service's consent page, and what
// happens when the service sends the browser back. A sign-in is to a suite: it asks for what
// every service a person turns on needs, and turns on those the person granted.
import type { Redacted } from "effect";
import { Clock, Context, Effect, Layer, Option, Semaphore } from "effect";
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
import { isGitHubCli, isOAuth } from "./contracts.ts";
import type { OAuthService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { copyPasted } from "./declared-copies.ts";
import { BegunOnPage } from "./declared-gate.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { askedOnly, askedScopes } from "./grant.ts";
import { changedSince, keepSignIn } from "./keep-renewal.ts";
import { clientBinding } from "./oauth-clients.ts";
import { OAuth } from "./oauth.ts";
import type { Tokens } from "./oauth.ts";
import { reviewExtras } from "./review-scopes.ts";
import { nameOf, say, statusSaid, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  crashedAsNotSaved,
  savedAfterwards,
  whileSaving,
} from "./saving-sign-in.ts";
import { choiceAfter, keptOut } from "./service-choice.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { reviewTab, signInPlan } from "./sign-in-plan.ts";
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
  /** The services the person left out, when they were asked. */
  readonly leftOut: readonly string[] | undefined;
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

/** Whether a sign-in adds to an account whose own sign-in still works, and so stands without it. */
const addsTo = (
  attempt: Attempt,
  existing: AccountRecord | undefined
): existing is AccountRecord =>
  !attempt.renew && existing?.status === "connected";

/**
 * Why a sign-in can no longer finish for the account it started on, if it cannot: a renewal finds
 * its account gone or narrowed (renewalGone), the account under the name is no longer the one it
 * started on (changedSince), or it has a service on that this sign-in did not ask for.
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
  // The grant replaces the account's: one that did not ask for a service the account has on now
  // (another sign-in turned it on meanwhile) would leave that service without its scopes.
  const asked = new Set(attempt.services.map(({ id }) => id));
  const beyond =
    (attempt.renew || addsTo(attempt, existing)) &&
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
  asked: attempt.services.map(({ id }) => id),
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

/** What a grant is enough for, of the services a sign-in asked for. */
interface Turned {
  readonly first: OAuthService;
  readonly left: readonly OAuthService[];
  readonly on: readonly OAuthService[];
}

/** How long a sign-in with a code waits: GitHub's codes last fifteen minutes. */
const BY_TOKEN_MINUTES = 15;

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
    replace?: boolean | Effect.Effect<boolean, never, AccountsEnv>,
    /**
     * The operator's client to sign in with, by connect's ref. Left out, an existing account signs
     * in with the client it is bound to, refused when that client is gone, and a new one with the
     * suite's default client.
     */
    clientRef?: string,
    confirmed?: string,
    /** The services the person left out for this account, kept once it finishes. */
    leftOut?: readonly string[]
  ) => Effect.Effect<Started, SignInFailed, AccountsEnv | CurrentSettings>;
  /**
   * Starts a sign-in whose token comes from elsewhere than a consent page (github-sign-in.ts):
   * `finish` waits for that token and saves the account as any sign-in's, or says why not.
   */
  readonly startByToken: (
    service: OAuthService,
    account: string,
    named: boolean,
    renew: boolean
  ) => Effect.Effect<
    {
      readonly attempt: string;
      /** What the token is to be asked for: all that the account's services need. */
      readonly scopes: readonly string[];
      readonly finish: (
        token: Effect.Effect<Redacted.Redacted, SignInFailed>
      ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
    },
    SignInFailed,
    AccountsEnv | CurrentSettings
  >;
  /**
   * Forget a sign-in that was started and will not be finished: its consent page never opened, or
   * `why` it ended, told to whoever follows it.
   */
  readonly forget: (state: string, why?: Said) => Effect.Effect<void>;
  /** The attempt a `state` belongs to, waiting or finished, for the way back to the console. */
  readonly attemptOf: (state: string | undefined) => string | undefined;
  /** Finish the sign-in the service sent the browser back for. */
  readonly finish: (
    params: Readonly<Record<string, string>>
  ) => Effect.Effect<Finished, SignInFailed, FinishEnv>;
}

export class SignIns extends Context.Service<SignIns, SignInsShape>()(
  "connect/SignIns"
) {}

/** What signing in needs: the OAuth server, the credentials, and the store a declared copy goes to. */
type SignInsNeed = Attempts | OAuth | Credentials | TokenStore;

// Keep the public callback separate from failure phrases, even if settings change during consent.
const mismatches = new WeakMap<SignInFailed, string>();
export const refusedRedirect = (error: SignInFailed) => mismatches.get(error);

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
        {
          readonly attempt: string;
          readonly result: Finished;
          readonly until: number;
        }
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
        replace?: boolean | Effect.Effect<boolean, never, AccountsEnv>,
        givenClient?: string,
        confirmed?: string,
        leftOut?: readonly string[]
      ) {
        yield* mayStart(given);
        const named = givenNamed === true;
        if (!isOAuth(given)) {
          return yield* signInFailed(
            "not_set_up",
            say("sign-in.takes-key", { service: nameOf(given) })
          );
        }
        // Signed in to with a code on its row, never by a consent page of connect's own client.
        if (isGitHubCli(given)) {
          return yield* signInFailed(
            "not_set_up",
            say("declared.start-in-console", { service: nameOf(given) })
          );
        }
        const at = yield* Clock.currentTimeMillis;
        tidy(at);
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* signInFailed("busy", say("sign-in.busy"));
        }
        const plan = yield* signInPlan(
          given,
          account,
          turnOn,
          site,
          renew,
          givenClient
        );
        const { asked, chosen, clientRef, existing, service } = plan;
        const reviewed =
          confirmed === undefined
            ? undefined
            : yield* reviewTab(
                oauth,
                plan,
                account,
                base ?? (yield* publicUrl)
              );
        if (reviewed?.publicReview.confirm !== confirmed) {
          return yield* signInFailed("not_set_up", say("sign-in.unavailable"));
        }
        // Only a start that can go ahead gives an old account its id.
        const startedOn =
          existing === undefined ? undefined : yield* accountIdOf(existing);
        const needed = union(asked.map((member) => member.auth.scopes));
        const more = union(
          asked.map((member) => member.auth.more_scopes ?? [])
        ).filter((scope) => !needed.includes(scope));
        const { app_name: appName, sign_in_minutes: minutes } =
          yield* settings.get;
        const redirectUri = callbackUri(base ?? (yield* publicUrl));
        const state = oauth4webapi.generateRandomState();
        const verifier = oauth4webapi.generateRandomCodeVerifier();
        const started = yield* oauth
          .authorize({
            appName,
            more,
            redirectUri,
            scopes: needed,
            service,
            state,
            verifier,
            clientRef: reviewed?.ref ?? clientRef,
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
        if (reviewed !== undefined) {
          const target = URL.parse(started.url);
          if (
            (reviewed.id !== undefined && started.clientId !== reviewed.id) ||
            started.clientRef !== reviewed.ref ||
            target?.origin !== reviewed.publicReview.address ||
            target.pathname !== reviewed.path
          ) {
            return yield* signInFailed(
              "not_set_up",
              say("sign-in.unavailable")
            );
          }
        }
        // Spend a page's one-use Replace only after checking the confirmed destination.
        const replacing = Effect.isEffect(replace)
          ? yield* replace
          : replace === true;
        const expiresAt = at + minutes * 60_000;
        const progress = yield* states.start(given.id, expiresAt);
        attempts.set(state, {
          progress,
          account,
          clientId: started.clientId,
          clientRef: started.clientRef,
          named,
          expiresAt,
          leftOut,
          redirectUri,
          scopes: started.scopes,
          service,
          services: asked,
          renew: renew === true,
          replace: replacing,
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

      // A suite's sign-ins are saved one at a time: what one checked of the account, such as the
      // services it has on, is still so when it is written.
      const saving = new Map<string, Semaphore.Semaphore>();
      const savingOf = (suite: string) => {
        const lock = saving.get(suite) ?? Semaphore.makeUnsafe(1);
        saving.set(suite, lock);
        return lock;
      };

      /** Checks a finished sign-in against the account as it is now, and saves it. */
      const keep = Effect.fnUntraced(function* keep(
        attempt: Attempt,
        tokens: Tokens,
        granted: readonly string[],
        /** The services it turns on, the first of which said who signed in, and those it does not. */
        { first, left, on }: Turned,
        identity: Effect.Success<ReturnType<typeof whoSignedIn>>
      ) {
        const { account, service } = attempt;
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

        // Adding services never takes away one that is on: the account's own sign-in still works,
        // so it stands, and this one, which would turn that service off, is not kept.
        const wasOn = addsTo(attempt, existing) ? onOf(existing) : {};
        const wouldGo = left.filter(({ id }) => Object.hasOwn(wasOn, id));
        if (wouldGo.length > 0) {
          return yield* signInFailed(
            "declined",
            say("sign-in.would-turn-off", {
              need: say(
                wouldGo.length === 1 ? "sign-in.needs" : "sign-in.need"
              ),
              services: namesOf(wouldGo),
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
          ...choiceAfter(existing, {
            asked: attempt.services.map(({ id }) => id),
            leftOut: keptOut(existing, attempt.leftOut, registered),
            on: on.map(({ id }) => id),
          }),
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
          yield* savedAfterwards(setDefault(suite, account));
        }
        return { at: connectedNow, record };
      });

      const exchanged = Effect.fnUntraced(function* exchanged(
        attempt: Attempt,
        state: string,
        params: Readonly<Record<string, string>>
      ) {
        const { service } = attempt;
        return yield* oauth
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
                  const error = signInFailed(
                    "service",
                    say("sign-in.redirect-mismatch", { suite })
                  );
                  mismatches.set(error, attempt.redirectUri);
                  return error;
                }
              }
              return signInFailed(
                "service",
                say("sign-in.not-completed", { suite })
              );
            })
          );
      });

      /** Saves what a finished sign-in's token opens, its declared copy with it. */
      const settle = Effect.fnUntraced(function* settle(
        attempt: Attempt,
        tokens: Tokens
      ) {
        const { service } = attempt;
        // A person may grant less than was asked; a service turns on only with all it needs.
        // What the answer says was granted is kept only where it was asked for.
        const granted = Option.match(tokens.scopes, {
          onNone: () => attempt.scopes,
          onSome: (said) =>
            askedOnly([...said, ...(tokens.shown ?? [])], attempt.scopes),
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
        const { at, record } = yield* keep(
          attempt,
          tokens,
          granted,
          { first, left, on },
          identity
        ).pipe(Semaphore.withPermits(savingOf(suite), 1));
        // A declared service's copy, now: over a key kept elsewhere only with this attempt's
        // own consent. The sign-in stands whatever the copy comes to; the row says so.
        yield* copyPasted(service, record, attempt.replace).pipe(
          Effect.provideService(TokenStore, store),
          Effect.provideService(Credentials, credentials),
          Effect.catchCause((cause) =>
            Effect.logWarning("its declared copy was not written", cause)
          )
        );
        yield* savedAfterwards(
          announceConnected(
            suiteName(service),
            record,
            at,
            suite === service.id
              ? ""
              : ` for ${on.map((member) => member.name).join(", ")}`
          )
        );
        return { record, service, withheld } satisfies Finished;
      });

      const complete = Effect.fnUntraced(function* complete(
        attempt: Attempt,
        state: string,
        params: Readonly<Record<string, string>>
      ) {
        const result = yield* settle(
          attempt,
          yield* exchanged(attempt, state, params)
        );
        finished.set(state, {
          attempt: attempt.progress.id,
          result,
          until: attempt.expiresAt,
        });
        return result;
      });

      const startByToken = Effect.fn("signIn.startByToken")(
        function* startByToken(
          given: OAuthService,
          account: string,
          named: boolean,
          renew: boolean
        ) {
          yield* mayStart(given);
          const { asked, chosen, existing, service } = yield* signInPlan(
            given,
            account,
            undefined,
            undefined,
            renew
          );
          const expiresAt =
            (yield* Clock.currentTimeMillis) + BY_TOKEN_MINUTES * 60_000;
          const suite = suiteNameOf(service);
          const progress = yield* states.start(given.id, expiresAt, undefined, {
            timeout: say("pin-sign-in.expired", { suite }),
          });
          const attempt: Attempt & { expiresAt: number } = {
            account,
            clientId: service.auth.client.type,
            clientRef: undefined,
            expiresAt,
            leftOut: undefined,
            named,
            onPage: yield* BegunOnPage,
            progress,
            redirectUri: "",
            renew,
            replace: false,
            scopes: union(asked.map(({ auth }) => askedScopes(auth))),
            service,
            services: asked,
            site: chosen,
            startedOn:
              existing === undefined ? undefined : yield* accountIdOf(existing),
            verifier: "",
          };
          return {
            attempt: progress.id,
            scopes: attempt.scopes,
            finish: (token: Effect.Effect<Redacted.Redacted, SignInFailed>) =>
              token.pipe(
                Effect.flatMap((accessToken) =>
                  whileSaving(
                    attempt,
                    settle(attempt, {
                      accessToken,
                      expiresIn: Option.none(),
                      refreshToken: Option.none(),
                      scopes: Option.none(),
                    })
                  )
                ),
                crashedAsNotSaved(
                  signInFailed("store", say("sign-in.not-saved"))
                ),
                Effect.tapError((failure) =>
                  progress.failed(fromSaid(failure))
                ),
                Effect.tap(({ record }) => progress.done(record.account))
              ),
          };
        }
      );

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
        forget: (state, why) =>
          Effect.gen(function* forget() {
            const attempt = attempts.get(state);
            attempts.delete(state);
            if (attempt !== undefined && why !== undefined) {
              yield* attempt.progress.failed(why);
            }
          }),
        attemptOf: (state = "") =>
          attempts.get(state)?.progress.id ?? finished.get(state)?.attempt,
        start,
        startByToken,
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
              attempt.progress.failed(fromSaid(error), refusedRedirect(error))
            ),
            Effect.tap(({ record }) => attempt.progress.done(record.account))
          );
        }),
      });
    })
  );
