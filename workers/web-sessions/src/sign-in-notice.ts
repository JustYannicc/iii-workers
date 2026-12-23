// Notices by itself that a person got in: it looks at the page they are on every two seconds and
// never moves it. What it sees only starts the site's own check, which decides.
import { Effect, Schedule } from "effect";

import type { Probe, Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { speaksFor } from "./origin.ts";
import { apiSignIn, ownPage } from "./rules.ts";
import { checksFor, classify } from "./session.ts";
import { asksOf } from "./turned-away.ts";
import { readApp } from "./whole-session.ts";

const EVERY = "2 seconds";
/** How often one tab may start the check by itself, for a page that only looks signed in. */
const MOST = 3;

const bare = (path: string) => path.replace(/(?<=.)\/+$/u, "");
const under = (path: string, places: readonly string[]) =>
  places.some((place) => path === place || path.startsWith(`${place}/`));

/** The pages the site signs a person in on, or stops them at on the way. */
const onTheWay = (site: Site) => {
  const { redirects } =
    "endpoint" in site.signed_in ? site.signed_in : { redirects: undefined };
  return [
    ...(redirects === undefined
      ? []
      : [...redirects.challenge, ...redirects.consent, ...redirects.login]),
    ...[site.sign_in?.path, site.sign_in_start?.path].flatMap((path) =>
      path === undefined || path === "/" ? [] : [bare(path)]
    ),
  ];
};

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
  if (matched.includes("asks") || under(path, onTheWay(site))) {
    return "neither";
  }
  // A page a visitor is never shown: being on it is what the site's check looks for.
  if ("endpoint" in site.signed_in && apiSignIn(site) === undefined) {
    const member = ownPage(site, site.signed_in.endpoint);
    if (bare(path) === bare(new URL(member ?? origin).pathname)) {
      return "in";
    }
  }
  return origin === site.origins[0] ? "left" : "neither";
};

/** Whether the site has a form of its own page, or keys its app holds once somebody is in. */
const hasKeys = (site: Site) =>
  (site.apis ?? []).some((api) =>
    (api.auth ?? []).some((auth) => "storage" in auth)
  );

/**
 * `next` ends once the person seems to be in, seen twice in a row, and not again for the same
 * page once the check said otherwise. A page that cannot be looked at says nothing.
 */
export const noticing = (tab: Tab, site: Site) => {
  const marker = site.signed_in.signed_out;
  const checks = {
    ...checksFor(site),
    asks: asksOf(site),
    signed_out: marker === undefined ? [] : [marker],
  };
  let asked = false;
  let shown = false;
  let times = 0;
  const look = Effect.gen(function* looking() {
    const seen = yield* tab.probe(checks);
    asked ||= seen.matched.includes("asks") || !speaksFor(site, seen.origin);
    const says = readPage(site, seen);
    if (says !== "left") {
      return says === "in";
    }
    // Off the form, on the site itself. An app says it by its keys, any other site by that alone.
    return hasKeys(site)
      ? (yield* readApp(tab, site, 1)) !== undefined
      : asked && site.sign_in !== undefined;
  }).pipe(Effect.orElseSucceed(() => false));
  return {
    next: Effect.gen(function* next() {
      let before = false;
      yield* look.pipe(
        Effect.map((now) => {
          const twice = now && before && !shown;
          before = now;
          shown &&= now;
          return twice;
        }),
        Effect.delay(EVERY),
        Effect.repeat({ schedule: Schedule.forever, until: (done) => done })
      );
      shown = true;
      times += 1;
      return yield* times > MOST ? Effect.never : Effect.succeed("noticed");
    }).pipe(Effect.as("noticed" as const)),
  };
};
