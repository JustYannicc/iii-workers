// Notices by itself that a person got in: it looks at the page they are on every two seconds and
// never moves it. What it sees only starts the site's own check, which decides.
import { Effect, Schedule } from "effect";

import { storageKeys } from "./auth.ts";
import type { Probe, Tab } from "./browser.ts";
import { isAllHere } from "./capture.ts";
import type { Site } from "./contracts.ts";
import { speaksFor } from "./origin.ts";
import { apiSignIn, ownPage, pathMatches } from "./rules.ts";
import { classify } from "./session.ts";
import { onTheWay, signingInChecks } from "./signing-in.ts";
import type { Saved } from "./store.ts";
import { readApp } from "./whole-session.ts";

const EVERY = "2 seconds";
/** How many looks in a row must say it: a page that shows it, or one that only follows the form. */
const LOOKS = { in: 2, left: 5 };
/** How often one tab may start the check by itself, for a page that only looks signed in. */
const MOST = 3;

const bare = (path: string) => path.replace(/(?<=.)\/+$/u, "");

/** What the open page says: they are in, they left the form for the site itself, or neither. */
const readPage = (site: Site, { matched, origin, path }: Probe) => {
  const what = classify(matched);
  if (
    !speaksFor(site, origin) ||
    matched.includes("signed_out") ||
    (what !== "fine" && what !== "signed_out")
  ) {
    return "neither";
  }
  if (matched.includes("signed_in")) {
    return "in";
  }
  if (matched.includes("asks") || onTheWay(site, path)) {
    return "neither";
  }
  // A page a visitor is never shown: being on it is what the site's check looks for.
  if ("endpoint" in site.signed_in && apiSignIn(site) === undefined) {
    const member = ownPage(site, site.signed_in.endpoint);
    return bare(path) === bare(new URL(member ?? origin).pathname)
      ? "in"
      : "neither";
  }
  return origin === site.origins[0] ? "left" : "neither";
};

/**
 * `next` ends once the person seems to be in, and not again for the same page once the check said
 * otherwise, unless `again` allows it. A page that cannot be looked at says nothing.
 */
export const noticing = (tab: Tab, site: Site) => {
  const checks = signingInChecks(site);
  const allHere = isAllHere(site);
  let asked = false;
  let shown = false;
  let times = 0;
  let held: Saved | undefined;
  let heldAt = "";
  let since = 0;
  /** Remembers what a page of the site holds for when the tab is closed, on each page and every ten seconds. */
  const remember = ({ origin, path }: Probe) =>
    Effect.gen(function* remembering() {
      const page = `${origin}${path}`;
      since += 1;
      if (!allHere || (page === heldAt && since < 5)) {
        return;
      }
      const app = yield* readApp(tab, site, 1);
      if (app !== undefined) {
        ({ held } = app);
        heldAt = page;
        since = 0;
      }
    });
  const look = Effect.gen(function* looking() {
    const seen = yield* tab.probe(checks);
    asked ||= seen.matched.includes("asks");
    const says = readPage(site, seen);
    if (says !== "neither") {
      yield* remember(seen);
    }
    if (says !== "left") {
      return says;
    }
    // Off the form, on the site itself. An app says it by the keys it holds.
    if (storageKeys(site).length > 0) {
      const app = yield* readApp(tab, site, 1);
      return app === undefined ? "neither" : "in";
    }
    // Any other site only by a page of its own a member uses: not one to reset a password on, nor
    // one that waits for a link from a mail.
    const known = site.pages.some((page) => pathMatches(page, seen.path));
    return asked &&
      site.sign_in !== undefined &&
      known &&
      !seen.matched.includes("asks_name")
      ? "left"
      : "neither";
  }).pipe(Effect.orElseSucceed(() => "neither" as const));
  const next = Effect.gen(function* next() {
    let inRow = 0;
    yield* look.pipe(
      Effect.map((says) => {
        inRow = says === "neither" ? 0 : inRow + 1;
        shown &&= says !== "neither";
        return (
          says !== "neither" &&
          !shown &&
          times < MOST &&
          site.ends_by_hand !== true &&
          inRow >= LOOKS[says]
        );
      }),
      Effect.delay(EVERY),
      Effect.repeat({ schedule: Schedule.forever, until: (done) => done })
    );
    shown = true;
    times += 1;
    return "noticed" as const;
  });
  return {
    again: Effect.sync(() => {
      shown = false;
    }),
    /** What the site's page last held, where that is all of a sign-in. */
    held: () => held,
    next,
  };
};
