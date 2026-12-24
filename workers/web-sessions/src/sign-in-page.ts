// The page a person signs in on, opened for them. The site's home can carry its sign-in link under
// the tab's own banner, where Continue looks like the way to the form.
import { Effect, Option, Schedule } from "effect";

import { clickable } from "./browser.ts";
import type { Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { ownPage } from "./rules.ts";
import { signInPage } from "./signing.ts";

const startOf = (site: Site) =>
  (site.sign_in_start === undefined
    ? undefined
    : ownPage(site, site.sign_in_start.path)) ?? signInPage(site);

/** A look a moving page cut off, or one too early, is made again for about ten seconds. */
const FOR_A_WHILE = { schedule: Schedule.spaced(500), times: 20 };

/** Clicks through to the form, and waits until the site has got there. */
const clickThrough = (tab: Tab, css: string) =>
  Effect.gen(function* through() {
    const from = yield* tab.probe({});
    const at = yield* clickable(tab, { css }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail("absent" as const),
          onSome: Effect.succeed,
        })
      ),
      Effect.retry(FOR_A_WHILE)
    );
    yield* tab.click(at);
    // The banner goes on the page that is open, and is gone with it: the redirects come first.
    let last = from;
    yield* Effect.gen(function* arrived() {
      const seen = yield* tab.probe({});
      const settled = seen.path === last.path && seen.origin === last.origin;
      last = seen;
      if (
        !settled ||
        (seen.path === from.path && seen.origin === from.origin)
      ) {
        return yield* Effect.fail("moving" as const);
      }
    }).pipe(Effect.retry(FOR_A_WHILE));
  });

/**
 * Opens the site's sign-in page: the one it names, its form's, or its home. A site that changed
 * its button leaves the person on the page it was on, as one that names none does.
 */
export const openSignIn = (tab: Tab, site: Site) =>
  Effect.gen(function* open() {
    yield* tab.go(startOf(site));
    const css = site.sign_in_start?.click;
    if (css !== undefined) {
      yield* clickThrough(tab, css).pipe(Effect.ignore);
    }
  });
