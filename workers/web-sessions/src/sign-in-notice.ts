// Notices by itself that a person got in: it looks at the page they are on every two seconds and
// never moves it. What it sees only starts the site's own check, which decides.
import { Clock, Effect } from "effect";

import { storageKeys } from "./auth.ts";
import type { Probe } from "./browser.ts";
import { isAllHere } from "./capture.ts";
import type { Site, Why } from "./contracts.ts";
import { isOwn, speaksFor } from "./origin.ts";
import { apiSignIn, hostsOf, ownPage, pathMatches } from "./rules.ts";
import { classify } from "./session.ts";
import type { SignInTab } from "./sign-in-tab.ts";
import { onTheWay, signingInChecks } from "./signing-in.ts";
import type { Saved } from "./store.ts";
import { lookInApp, readApp } from "./whole-session.ts";

const EVERY = "2 seconds";
/** How many looks in a row must say it: a page that shows it, or one that only follows the form. */
const LOOKS = { in: 2, left: 5 };
/** How often one tab may start the check by itself, for a page that only looks signed in. */
const MOST = 3;

type Says = "in" | "left" | "neither";

/**
 * A page of Cloudflare's that stands before the site's own, by the script that runs its check. A probe
 * counts only what can be seen, which no script can: so it asks for the page that has it.
 */
export const WALL =
  'html:has(script[src*="/challenge-platform/"][src*="/orchestrate/"])';

/** What a page shows, by our own names for it, the first that holds. */
const SHOWS: readonly (readonly [string, readonly string[]])[] = [
  ["security_check", ["wall"]],
  ["second_factor", ["second_factor"]],
  ["confirm_identity", ["confirm_identity"]],
  ["payment_confirmation", ["payment_confirmation"]],
  // A member's page can have a form too, such as one for a new password.
  ["signed_in", ["signed_in"]],
  ["form", ["asks", "sign_in_form"]],
  // Before a field for an address or a text alone, which a visitor's page can have for a newsletter
  // or a search.
  ["signed_out", ["signed_out"]],
  ["form", ["asks_name", "asks_text"]],
];

/** What kind of page they were on: our own words for it, never its address or what it says. */
const kindOf = (site: Site, { matched, origin }: Probe) => {
  // As a look at the page takes it: only the site's own word, and none beside a visitor's sign.
  const isMember = speaksFor(site, origin) && !matched.includes("signed_out");
  const names = new Set(
    matched.filter((name) => name !== "signed_in" || isMember)
  );
  const [shows] = SHOWS.find(([, any]) =>
    any.some((name) => names.has(name))
  ) ?? ["nothing_known"];
  return {
    at: isOwn(site, origin) ? "site" : "elsewhere",
    // Apart from the rest: a form can have one beside it that asks for nothing.
    captcha: matched.includes("captcha"),
    shows,
  };
};

type LastPage = ReturnType<typeof kindOf>;

/**
 * Whether such a page is a check for people that lets nobody on: Cloudflare's in front of a site, or
 * another site's with a captcha and nothing else iii knows. One beside a form may ask for nothing.
 */
const isCheck = ({ at, captcha, shows }: LastPage) =>
  shows === "security_check" ||
  (captcha && at === "elsewhere" && shows === "nothing_known");

/** What the site's check says of a sign-in nobody finished, where the page they were on says more. */
const SAYS_LITTLE = new Set<Why>([
  "captcha",
  "check_refused",
  "sign_in_incomplete",
  "unexpected_redirect",
]);

/** What asks a person who they are. A text field alone can be where a captcha's answer goes. */
const ASKS_WHO = ["asks", "asks_name", "sign_in_form"];

/** The page last seen, and whether it had a form to sign in with. */
interface Seen {
  readonly asksWho: boolean;
  readonly page: LastPage;
}

/**
 * Why an unfinished sign-in ended: at a security check they were not past, or, with a form to sign in
 * with in front of them, only that it was not finished, whatever stood beside the form.
 */
export const endedAs = (why: Why, last: Seen | undefined): Why => {
  if (last === undefined || !SAYS_LITTLE.has(why)) {
    return why;
  }
  if (isCheck(last.page)) {
    return "captcha";
  }
  return why === "captcha" && last.page.shows === "form" && last.asksWho
    ? "sign_in_incomplete"
    : why;
};

/** What the site's page last held, and whether it looked like somebody was in. */
export interface HeldPage {
  readonly seemsIn: boolean;
  readonly session: Saved;
}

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

// A pattern for any page at some depth, such as `/*` or `/**`, but not `/`, the home page.
const ONLY_STARS = /^[/*]*\*\/?$/u;

/**
 * `next` ends once the person seems to be in, and not again for the same page once the check said
 * otherwise, unless `again` allows it. One missed look says nothing.
 */
export const noticing = (tab: SignInTab, site: Site) => {
  const checks = { ...signingInChecks(site), wall: [WALL] };
  const allHere = isAllHere(site);
  let asked = false;
  let shown = false;
  let times = 0;
  let held: HeldPage | undefined;
  let heldAt = "";
  let since = 0;
  let last: Seen | undefined;
  /**
   * What a page of the site holds, for when the tab is closed: read on each new page and every ten
   * seconds, and forgotten as soon as a page shows that nobody is in, or is not the app's own.
   */
  const remember = ({ matched, origin, path }: Probe, says: Says) =>
    Effect.gen(function* remembering() {
      if (
        !matched.includes("signed_in") &&
        (matched.includes("asks") ||
          matched.includes("signed_out") ||
          !isOwn(site, origin) ||
          onTheWay(site, path))
      ) {
        held = undefined;
        heldAt = "";
        return;
      }
      const page = [origin, path, ...matched.toSorted()].join(" ");
      since += 1;
      if (!allHere || !isOwn(site, origin)) {
        return;
      }
      if (page === heldAt && since < 5) {
        return;
      }
      const app = yield* lookInApp(tab, site);
      if (app.found === "no_keys") {
        // Without the keys the app holds for a person, nobody is in. Read again at the next look.
        held = undefined;
        heldAt = "";
      }
      if (app.found === "unread" && held !== undefined && says === "in") {
        // What it held a moment ago is of somebody the page now shows to be in.
        held = { ...held, seemsIn: true };
      }
      if (app.found === "page") {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString();
        held = {
          seemsIn: says !== "neither",
          session: { ...app.held, hosts: [...hostsOf(site)], saved_at: at },
        };
        heldAt = page;
        since = 0;
      }
    });
  /** What the page says, once more is asked of one that only follows the form. */
  const judged = (seen: Probe) =>
    Effect.gen(function* judging() {
      const says = readPage(site, seen);
      if (says !== "left") {
        return says;
      }
      // Off the form, on the site itself. An app says it by the keys it holds.
      if (storageKeys(site).length > 0) {
        const app = yield* readApp(tab, site, 1);
        return app === undefined ? "neither" : "in";
      }
      // Any other site only by a page of its own a member uses: not one to reset a password on, nor
      // one that waits for a link from a mail. A pattern of stars alone (`/*`) names no such page.
      const known = site.pages.some(
        (page) => !ONLY_STARS.test(page) && pathMatches(page, seen.path)
      );
      return asked &&
        site.sign_in !== undefined &&
        known &&
        !seen.matched.includes("asks_name")
        ? "left"
        : "neither";
    });
  const look = Effect.gen(function* looking() {
    const all = yield* tab.probe(checks);
    last = {
      asksWho: ASKS_WHO.some((name) => all.matched.includes(name)),
      page: kindOf(site, all),
    };
    // Only for the word above: what is noticed and held goes by the site's own checks.
    const seen = {
      ...all,
      matched: all.matched.filter((name) => name !== "wall"),
    };
    asked ||= seen.matched.includes("asks");
    const says = yield* judged(seen);
    yield* remember(seen, says);
    return says;
  }).pipe(
    Effect.catchTag("BrowserFailed", () =>
      tab.interrupted.pipe(
        Effect.map((lost) =>
          lost ? ("interrupted" as const) : ("neither" as const)
        )
      )
    )
  );
  const next = Effect.gen(function* next() {
    let inRow = 0;
    for (;;) {
      yield* Effect.sleep(EVERY);
      const says = yield* look;
      if (says === "interrupted") {
        return says;
      }
      inRow = says === "neither" ? 0 : inRow + 1;
      shown &&= says !== "neither";
      if (
        says !== "neither" &&
        !shown &&
        times < MOST &&
        site.ends_by_hand !== true &&
        inRow >= LOOKS[says]
      ) {
        shown = true;
        times += 1;
        return "noticed" as const;
      }
    }
  });
  return {
    again: Effect.sync(() => {
      shown = false;
    }),
    /** What the site's page last held, where that is all of a sign-in. */
    held: () => held,
    /** The kind of page last seen, for a sign-in that ends unfinished. */
    lastPage: () => last?.page,
    /** Why it ended unfinished, by the page last seen: `why` where that says no more. */
    endedAs: (why: Why) => endedAs(why, last),
    next,
  };
};
