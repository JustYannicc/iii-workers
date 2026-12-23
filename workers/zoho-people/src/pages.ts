import type { Account } from "connect/contracts";
// The other route: Zoho People's web app in iii's browser worker, for what the API does not show
// or refuses. The browser worker's profile holds a Zoho sign-in the person made in a tab this
// worker opened; this worker never sees a password. Each call opens its own tab and closes it after.
//
// The browser worker has one profile, so at each data centre it is signed in as one person.
// zoho-people::pages::sign-in records whose sign-in that is (the connect account's Zoho id), in
// iii's state worker, and every other page call refuses an account that is not that person.
import { Duration, Effect, Option, Schedule } from "effect";
import { KeyValueStore } from "effect/persistence";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  BrowserUnavailable,
  WebSignInRequired,
  readPage,
  signIn,
} from "./contracts/pages.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import {
  act,
  elements,
  handoff,
  navigate,
  startSession,
  stopSession,
} from "./web/browser.ts";

/** The scope in iii's state worker where whose web sign-in each data centre holds is kept. */
export const WEB_SCOPE = "zoho-people.web";

// A tab outlives its call by this much at most, should the call die before closing it.
const SPARE = Duration.minutes(5);
// iii gives a call 30 seconds unless told otherwise; the browser's own waits are longer.
const after = (wait: Duration.Duration) =>
  Duration.sum(wait, Duration.seconds(15));

const unavailable = (failure: { readonly message: string }) =>
  new BrowserUnavailable({ reason: failure.message });

// Zoho sends a browser that is not signed in to its accounts server.
const signedOut = (url: string) => {
  const { hostname } = new URL(url);
  return hostname.startsWith("accounts.") || !hostname.startsWith("people.");
};

const siteOf = (account: Account) => account.site ?? "zoho.com";

/** Whose sign-in the browser holds at the account's data centre, as pages::sign-in recorded it. */
const ownerAt = (account: Account) =>
  KeyValueStore.KeyValueStore.pipe(
    Effect.flatMap((store) => store.get(siteOf(account))),
    Effect.map((kept) =>
      kept === undefined ? Option.none() : Option.some(kept)
    ),
    Effect.mapError(unavailable)
  );

/** Refuse an account the browser is not signed in as. */
const mustBeOwner = Effect.fn("zoho-people.mustBeOwner")(function* mustBeOwner(
  account: Account
) {
  const owner = yield* ownerAt(account);
  if (Option.isNone(owner) || owner.value !== account.identity.id) {
    return yield* new WebSignInRequired({
      reason: `iii's browser worker is not signed in to Zoho at ${siteOf(account)} as ${account.identity.name}.`,
    });
  }
});

/** A tab on the web app for one call, closed afterwards whatever happens. */
const withTab = <A, E, R>(
  account: Account,
  lasts: Duration.Duration,
  use: (tab: {
    readonly id: string;
    readonly url: string;
  }) => Effect.Effect<A, E, R>
) =>
  Effect.acquireUseRelease(
    call(startSession, {
      ttl_ms: Duration.toMillis(Duration.sum(lasts, SPARE)),
      url: `https://people.${siteOf(account)}/`,
    }).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap((started) =>
        started.error === undefined || started.error === null
          ? Effect.succeed({ id: started.session_id, url: started.url })
          : Effect.fail(new BrowserUnavailable({ reason: started.error }))
      )
    ),
    use,
    (opened) => call(stopSession, { session_id: opened.id }).pipe(Effect.ignore)
  );

// A page the browser worker is still loading, or whose script has not drawn anything yet.
const loading = (page: { readonly busy?: boolean; readonly text: string }) =>
  page.busy === true || page.text.trim() === "";

/** Read the page once it has finished loading, within page_wait_seconds. */
const settled = (session: string, wait: Duration.Duration) =>
  Effect.gen(function* read() {
    // Only a page still loading is read again; a browser worker that does not answer fails at once.
    const page = yield* call(elements, { session_id: session }).pipe(
      Effect.mapError(unavailable),
      Effect.repeat({
        schedule: Schedule.exponential("250 millis").pipe(
          Schedule.upTo({ duration: wait })
        ),
        while: loading,
      })
    );
    if (signedOut(page.url)) {
      return yield* new WebSignInRequired({
        reason: "Zoho asked the browser to sign in again.",
      });
    }
    return loading(page)
      ? yield* new BrowserUnavailable({
          reason: `${page.url} did not finish loading in ${Duration.format(wait)}`,
        })
      : page;
  });

/** Go to a page of the web app, by its address after zp#, in an open tab. */
const open = (session: string, landed: string, page: string) =>
  Effect.gen(function* go() {
    if (signedOut(landed)) {
      return yield* new WebSignInRequired({
        reason: "iii's browser worker is not signed in to Zoho People.",
      });
    }
    const at = new URL(landed);
    // The web app lives at /<organisation>/zp; Zoho's home redirect has already put us there.
    at.hash = page;
    const { page_wait_seconds: seconds } = yield* settings.get;
    const wait = Duration.seconds(seconds);
    const went = yield* call(
      navigate,
      {
        session_id: session,
        timeout_ms: Duration.toMillis(wait),
        url: at.href,
      },
      { timeout: after(wait) }
    ).pipe(Effect.mapError(unavailable));
    if (!went.ok) {
      return yield* new BrowserUnavailable({
        reason: went.error ?? `could not open ${at.href}`,
      });
    }
    if (signedOut(went.url)) {
      return yield* new WebSignInRequired({
        reason: "Zoho asked the browser to sign in again.",
      });
    }
    return yield* settled(session, wait);
  });

const pageTime = settings.get.pipe(
  Effect.map(({ page_wait_seconds: seconds }) => Duration.seconds(seconds * 3))
);

export const readPageLive = implement(readPage, (input) =>
  Effect.gen(function* pageRead() {
    const log = yield* EvlogLogger;
    log.set({ "zoho-people": { page: input.page, route: "browser" } });
    const found = yield* service.find(input.account);
    yield* mustBeOwner(found);
    const page = yield* withTab(found, yield* pageTime, (tab) =>
      open(tab.id, tab.url, input.page)
    );
    return { text: page.text, title: page.title, url: page.url };
  })
);

export const signInLive = implement(signIn, (input) =>
  Effect.gen(function* webSignIn() {
    const { sign_in_minutes: configured } = yield* settings.get;
    const wait = Duration.minutes(input.minutes ?? configured);
    const found = yield* service.find(input.account);
    const owner = yield* ownerAt(found);
    const mine = Option.isSome(owner) && owner.value === found.identity.id;
    const result = yield* withTab(found, wait, (tab) =>
      Effect.gen(function* waitForPerson() {
        if (mine && !signedOut(tab.url)) {
          return { signed_in: true, url: tab.url };
        }
        // Signed in already, but as someone else or as nobody this worker knows: the person signs
        // out first. Either way only the person can sign in.
        const instructions = signedOut(tab.url)
          ? `Sign in to Zoho People as ${found.identity.name}, then press the button.`
          : `This browser is signed in to Zoho, but not known to be ${found.identity.name}. Sign out of Zoho in this tab, sign in as ${found.identity.name}, then press the button.`;
        const waited = yield* call(
          handoff,
          {
            confirm_label: "I'm signed in",
            instructions,
            session_id: tab.id,
            timeout_ms: Duration.toMillis(wait),
          },
          { timeout: after(wait) }
        ).pipe(Effect.mapError(unavailable));
        // Pressing the button is the person's word for who signed in; the tab must at least be on
        // the web app.
        return {
          signed_in: waited.confirmed && !signedOut(waited.url),
          url: waited.url,
        };
      })
    );
    if (result.signed_in) {
      yield* KeyValueStore.KeyValueStore.pipe(
        Effect.flatMap((store) => store.set(siteOf(found), found.identity.id)),
        Effect.mapError(unavailable)
      );
    }
    return result;
  })
);

/** The words on the web app's button for checking in or out. */
const BUTTON = {
  in: /^check[\s-]?in$/iu,
  out: /^check[\s-]?out$/iu,
} as const;

/**
 * Press the Check-in or Check-out button on the web app's home page, as a person would: for an
 * account whose role Zoho does not let check itself in through the API.
 */
export const pressCheck = (
  account: string | undefined,
  direction: "in" | "out"
) =>
  Effect.gen(function* press() {
    const found = yield* service.find(account);
    yield* mustBeOwner(found);
    return yield* withTab(found, yield* pageTime, (tab) =>
      Effect.gen(function* click() {
        const page = yield* open(tab.id, tab.url, "home/dashboard");
        const button = page.elements.find(
          (element) =>
            element.role === "button" &&
            BUTTON[direction].test(element.label.trim())
        );
        if (button === undefined) {
          return yield* new BrowserUnavailable({
            reason: `the home page shows no Check-${direction} button`,
          });
        }
        const clicked = yield* call(act, {
          action: "click",
          ref: button.ref,
          session_id: tab.id,
        }).pipe(Effect.mapError(unavailable));
        if (!clicked.ok) {
          return yield* new BrowserUnavailable({
            reason: clicked.detail ?? "the click did not land",
          });
        }
        return { ok: true as const };
      })
    );
  });
