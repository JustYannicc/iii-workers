// A hash navigation alone leaves the old view readable. Leave it for a blank document in
// this tab, then open the new address by GET. A reload could submit a form a second time.
import { Effect, Schedule } from "effect";

import { BrowserFailed, STEP_MS } from "./browser.ts";
import type { View } from "./browser.ts";
import { NotAllowed } from "./contracts.ts";
import { isCredentialParam } from "./credentials.ts";
import { declaredFragment, holdsControl } from "./rules.ts";
import { checksFor, inspectPage } from "./session.ts";
import type { Run } from "./steps.ts";

type FragmentRun = Pick<Run, "account" | "site" | "tab" | "take" | "visitor">;

const unavailable = () =>
  new BrowserFailed({
    reason: "the fragment did not open in a fresh document in time",
  });

/** A document can go away while the browser runs the probe. Only the probe is repeated. */
const nextDocument = (r: FragmentRun, after: number, blank: boolean) =>
  r.tab.view(blank ? {} : checksFor(r.site)).pipe(
    Effect.filterOrFail(
      (view) =>
        view.complete &&
        view.started > after &&
        (view.address === "about:blank") === blank,
      unavailable
    ),
    Effect.retry({ schedule: Schedule.spaced(100) })
  );

const onPage = (r: FragmentRun, view: View) =>
  Effect.gen(function* check() {
    const url = URL.parse(view.address);
    if (
      url === null ||
      url.username !== "" ||
      url.password !== "" ||
      url.protocol === "blob:"
    ) {
      return yield* new NotAllowed({
        site: r.site.id,
        reason: "the fragment needs a page of the site",
      });
    }
    yield* inspectPage(
      { origin: url.origin, path: url.pathname, matched: view.matched },
      r.site,
      r.account,
      r.visitor,
      true
    );
    return url;
  });

const visit = (r: FragmentRun, fragment: string) =>
  Effect.gen(function* open() {
    const current = yield* r.tab.view(checksFor(r.site));
    const target = yield* onPage(r, current);
    if (
      holdsControl(target.search) ||
      [...target.searchParams.keys()].some(isCredentialParam)
    ) {
      return yield* new NotAllowed({
        site: r.site.id,
        reason: "the page's query cannot be sent again",
      });
    }
    target.hash = fragment;
    yield* r.tab.leave;
    const blank = yield* nextDocument(r, current.started, true);
    yield* r.tab
      .go(target.href, "document")
      .pipe(Effect.tapError(() => r.tab.leave.pipe(Effect.ignore)));
    const fresh = yield* nextDocument(r, blank.started, false);
    const landed = yield* onPage(r, fresh);
    if (!declaredFragment(r.site, landed.hash.slice(1))) {
      return yield* new NotAllowed({
        site: r.site.id,
        reason: "the page did not open a declared fragment",
      });
    }
  });

/** Keep the address and any browser error that repeats it out of spans and results. */
export const openFragment = (r: FragmentRun, fragment: string) =>
  r.take.pipe(
    Effect.andThen(
      visit(r, fragment).pipe(
        Effect.withTracerEnabled(false),
        Effect.timeoutOrElse({
          duration: STEP_MS,
          orElse: () => Effect.fail(unavailable()),
        }),
        Effect.catchTag("BrowserFailed", () => Effect.fail(unavailable()))
      )
    )
  );
