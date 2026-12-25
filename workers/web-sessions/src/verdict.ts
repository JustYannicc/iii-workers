// What the site's own check says of a tab, and what its page shows when the answer is not a yes.
// A page that shows a sign-in form, a security check or the site's own signed-out element is a
// real no. Anything else may be our check that is wrong, not the sign-in.
import { Effect, Option, Schedule } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";

import { challenge, renewalWindow } from "./app-check.ts";
import type { RenewalWindow } from "./app-check.ts";
import type { Probe, Tab } from "./browser.ts";
import type { Site, Why } from "./contracts.ts";
import { apiSignIn, hostsOf, ownPage } from "./rules.ts";
import { checksFor } from "./session.ts";
import { isSignedIn } from "./signing.ts";
import type { Turn } from "./steps.ts";
import { noting } from "./visit.ts";
import type { Visit } from "./visit.ts";

/** Why a check gave no yes, as the account's record says it. */
interface Reason {
  readonly why: Why;
  readonly fix: string | undefined;
  readonly status: number | undefined;
}

const reasonFor = (why: Why, fix?: string, status?: number): Reason => ({
  fix,
  status,
  why,
});

/**
 * What became of the site's test: it was answered, it got no answer that says anything, or the
 * account's pace left no turn for it and it was not made.
 */
type Checked = "answered" | "not_made" | "unanswered";

export type Verdict =
  | { readonly answer: "yes"; readonly renewal: RenewalWindow }
  | {
      readonly answer: "no" | "unknown";
      readonly checked: Checked;
      readonly reason: Reason;
    };

/** What says that the site could not be asked, or its answer not be read. */
const NO_ANSWER: ReadonlySet<Why> = new Set<Why>([
  "check_refused",
  "sign_in_unavailable",
]);

/** What is kept of a test that gave no yes. */
const noYes = (checked: Checked, reason: Reason) => ({ checked, reason });

/** Reasons that can be our check's fault. Every other one is the page asking for the person. */
const UNSURE: ReadonlySet<Why> = new Set<Why>([
  "check_refused",
  "sign_in_unavailable",
  "signed_out",
  "unexpected_redirect",
]);

/** The page the check ends on when nothing is wrong. */
const expectedPath = (site: Site) => {
  if ("css" in site.signed_in) {
    return ownPage(site, site.signed_in.path);
  }
  return apiSignIn(site) === undefined
    ? ownPage(site, site.signed_in.endpoint)
    : `${site.origins[0]}/`;
};

/** The page says by itself, by what it shows, what this code asks of it. */
const seenOn = (site: Site, { matched, origin, path }: Probe) => {
  const known = hostsOf(site).includes(origin);
  // A form that asks for the user first has no password field yet.
  const form =
    matched.includes("sign_in_form") ||
    (matched.includes("sign_in_user") && matched.includes("sign_in_next"));
  return {
    on_expected_path: path === URL.parse(expectedPath(site) ?? "")?.pathname,
    on_site: site.origins.includes(origin),
    sign_in_form: known && form,
    signed_in_element: matched.includes("signed_in"),
    signed_out_element: known && matched.includes("signed_out"),
  };
};

/** What the page shows that is a real no: what it asks of the person, or that nobody is signed in. */
const lookAt = (
  tab: Tab,
  site: Site,
  renewal: RenewalWindow,
  /** Whether the signed-out element says it here, seen once. */
  once: boolean
) => {
  const { next, username } = site.sign_in ?? {};
  const { signed_out: marker } = site.signed_in;
  const checks = {
    ...checksFor(site),
    sign_in_next: next === undefined ? [] : [next],
    sign_in_user: username === undefined ? [] : [username],
    signed_out: marker === undefined ? [] : [marker],
  };
  return Effect.gen(function* look() {
    const probed = yield* tab.probe(checks);
    const seen = seenOn(site, probed);
    // Only these yes and no answers go on the check's wide event, never what the page holds.
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (Option.isSome(log)) {
      log.value.set({ web: { check: seen } });
    }
    const asks = challenge(probed);
    if (asks !== undefined) {
      return asks;
    }
    // A check that took the app's key away signed the page out itself.
    if (renewal?.took.key === true) {
      return;
    }
    return (once && seen.signed_out_element) ||
      (seen.sign_in_form && !seen.signed_in_element)
      ? ("signed_out" as const)
      : undefined;
  }).pipe(
    // A script can be cut off as the page moves on. A closed tab keeps failing.
    Effect.retry({ schedule: Schedule.spaced(250), times: 2 }),
    Effect.orElseSucceed(constUndefined)
  );
};

/** Runs the site's test in the tab after a person signed in there. Never fails. */
export const verdictOf = (tab: Tab, site: Site, account: string, turn: Turn) =>
  Effect.gen(function* verdict() {
    const renewal = renewalWindow(site);
    const visit: Visit = { opened: false };
    const failed = yield* isSignedIn(
      noting(tab, visit),
      site,
      account,
      turn,
      renewal,
      true
    ).pipe(
      Effect.map((yes) =>
        yes ? undefined : noYes("answered", reasonFor("signed_out"))
      ),
      Effect.catchTag("NeedsPerson", ({ check_status: status, fix, why }) =>
        Effect.succeed(
          noYes(
            NO_ANSWER.has(why) ? "unanswered" : "answered",
            reasonFor(why, fix, status)
          )
        )
      ),
      Effect.catch(({ _tag }) =>
        Effect.succeed(
          noYes(
            _tag === "TooFast" && !visit.opened ? "not_made" : "unanswered",
            reasonFor("sign_in_unavailable")
          )
        )
      )
    );
    if (failed === undefined) {
      return { answer: "yes", renewal } satisfies Verdict;
    }
    const { checked, reason } = failed;
    // An app whose check takes two visits to call it a sign-out shows its login choice for a failed
    // lookup too. Only that check's own no counts it, never one look after it ran out of time.
    const once =
      apiSignIn(site)?.signed_out === undefined || reason.why === "signed_out";
    const shown = yield* lookAt(tab, site, renewal, once);
    if (!UNSURE.has(reason.why)) {
      return { answer: "no", checked, reason } satisfies Verdict;
    }
    if (shown === undefined) {
      return { answer: "unknown", checked, reason } satisfies Verdict;
    }
    // What the page asks for can come up after the check gave its reason.
    return {
      answer: "no",
      checked,
      reason: shown === "signed_out" ? reason : reasonFor(shown),
    } satisfies Verdict;
  });
