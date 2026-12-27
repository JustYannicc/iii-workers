// The whole of a sign-in the check could not confirm, or nothing. The check can clear a token the
// site refused, so the app's own page is read before it. What the page holds after the check is
// newer, so it wins where both have a value. The other places' cookies are collected last.
import { Clock, Effect, Schedule } from "effect";

import { holdsKey } from "./auth.ts";
import type { Tab } from "./browser.ts";
import { readHere, visitOthers } from "./capture.ts";
import type { Site, TooFast } from "./contracts.ts";
import { noteCapture } from "./login-pages.ts";
import { familyOf, isOwn } from "./origin.ts";
import type { Pace } from "./pace.ts";
import { hostsOf } from "./rules.ts";
import { addedOnto, empty } from "./saved.ts";
import type { Saved } from "./store.ts";
import { showsSignIn } from "./turned-away.ts";

interface OwnPage {
  readonly here: string;
  readonly held: Saved;
}

/** Whether every storage key the site's headers come from has a value, on the origins asked about. */
const holdsKeys = (
  site: Site,
  saved: Saved,
  asked: (origin: string) => boolean
) =>
  (site.apis ?? []).every((api) =>
    (api.auth ?? []).every(
      (auth) =>
        !("storage" in auth) || !asked(auth.origin) || holdsKey(saved, auth)
    )
  );

/** What the app's own page holds now, on top of `held`. The tab is not moved. */
const readOwn = (tab: Tab, site: Site, held: Saved) =>
  Effect.gen(function* own() {
    const seen = yield* tab.probe({});
    if (!isOwn(site, seen.origin)) {
      return;
    }
    const page = yield* readHere(tab, held, seen, false);
    return page === undefined
      ? undefined
      : ({ here: seen.origin, held: page.next } satisfies OwnPage);
  }).pipe(Effect.catchTag("BrowserFailed", () => Effect.void));

/**
 * One look at the app's own page: what it holds, that it holds no keys for a person, or that it
 * could not be read, as when it moves or its tab closes meanwhile, which says nothing.
 */
export const lookInApp = (tab: Tab, site: Site) =>
  readOwn(tab, site, empty).pipe(
    Effect.map((page) => {
      if (page === undefined) {
        return { found: "unread" as const };
      }
      return holdsKeys(site, page.held, (origin) => isOwn(site, origin))
        ? { found: "page" as const, held: page.held }
        : { found: "no_keys" as const };
    })
  );

/** The app's own page once it holds its keys, looked at again while a script may still write them. */
export const readApp = (tab: Tab, site: Site, looks = 3) =>
  readOwn(tab, site, empty).pipe(
    Effect.map((page) =>
      page !== undefined &&
      holdsKeys(site, page.held, (origin) => isOwn(site, origin))
        ? page
        : undefined
    ),
    Effect.repeat({
      schedule: Schedule.spaced(250),
      times: looks - 1,
      while: (page) => page === undefined,
    })
  );

const mergedStores = (
  before: Saved["storage"] | undefined,
  now: Saved["storage"] | undefined
) =>
  Object.fromEntries(
    [...new Set([...Object.keys(before ?? {}), ...Object.keys(now ?? {})])].map(
      (origin) => [origin, { ...before?.[origin], ...now?.[origin] }]
    )
  );

/** `now` with what `before` held and the check, or a page after it, took away. */
const withLost = (before: Saved, now: Saved): Saved => ({
  ...addedOnto(before, now),
  session_storage: mergedStores(before.session_storage, now.session_storage),
  storage: mergedStores(before.storage, now.storage),
});

/**
 * The session as the tab leaves it after a check that gave no answer: `before` is what the app
 * held when the check began. Nothing when a part is missing, since half a sign-in is never kept.
 *
 * In a `check` of one that is kept already, a page that asks to sign in or cannot be looked at may
 * hold a visitor's session: nothing then when that is the app's own page, and any other place of the
 * site keeps what it had. Right after the person signed in there is none older to protect.
 */
export const wholeSession = (
  tab: Tab,
  site: Site,
  before: OwnPage | undefined,
  take: Effect.Effect<void, TooFast, Pace>,
  mode: "check" | "sign-in" = "sign-in"
) =>
  Effect.gen(function* whole() {
    const home = take.pipe(
      Effect.andThen(tab.go(`${site.origins[0]}/`)),
      Effect.catchTag("BrowserFailed", () => Effect.void)
    );
    const app =
      before === undefined
        ? ((yield* readApp(tab, site)) ??
          (yield* home.pipe(Effect.andThen(readApp(tab, site, 12)))))
        : ((yield* readOwn(tab, site, before.held)) ?? before);
    if (app === undefined) {
      return;
    }
    // Looked at after the read: a page can still move to its form.
    const away =
      mode === "check" &&
      // Swallowed on purpose: a page that cannot be looked at counts as a visitor's.
      (yield* showsSignIn(tab, site).pipe(Effect.orElseSucceed(() => true)));
    if (away) {
      return;
    }
    const visited = yield* visitOthers(
      tab,
      site,
      app.held,
      app.here,
      mode,
      take
    );
    yield* noteCapture(site, {
      ...visited,
      before: mode === "check" ? before?.held : undefined,
    });
    const next = withLost((before ?? app).held, visited.next);
    const family = familyOf(site);
    if (!holdsKeys(site, next, (origin) => family.includes(origin))) {
      // The person is asked again on the app, not on the last place visited.
      yield* home;
      return;
    }
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    return { ...next, hosts: next.hosts ?? [...hostsOf(site)], saved_at: at };
  }).pipe(Effect.catchTag("TooFast", () => Effect.void));
