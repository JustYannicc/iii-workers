// What a commit checks right before it acts. The preview that names the terms (what is paid, to
// whom it goes, what is published) is the step right before the commit, but a page's own script
// can change it in between, or move the tab within the site. So at the commit the tab must still
// be on the page that preview read, and that preview, read again, must read the same; otherwise
// nothing is clicked.
import { Effect, Predicate, Schema } from "effect";

import type { BrowserFailed, Tab } from "./browser.ts";
import { NotAllowed, NotAsAgreed, PageChanged } from "./contracts.ts";
import type { SiteUnavailable, Step } from "./contracts.ts";
import { canonical } from "./preview.ts";
import { termFields } from "./step-shape.ts";

type Preview = Extract<Step, { readonly do: "preview" }>;

/** The preview right before the commit, as it was read: where, and what. */
export interface ReadBefore {
  readonly step: Preview;
  readonly origin: string;
  readonly path: string;
  readonly value: Schema.Json;
}

/** The exact spelling seen on the button, for the final look after spending the nonce. */
export const buttonAt = (before: ReadBefore | undefined) => {
  if (
    before?.step.act === undefined ||
    !Schema.is(Schema.JsonObject)(before.value)
  ) {
    return;
  }
  const button = before.value[before.step.act];
  return Predicate.isString(button) ? button : undefined;
};

/** Fails, before the commit at `index` (0-based) acts, when the page is not as that preview read it. */
export const sameAtTheClick = (
  tab: Tab,
  site: string,
  before: ReadBefore,
  index: number
) =>
  Effect.gen(function* check() {
    const seen = yield* tab.probe({});
    if (seen.origin !== before.origin || seen.path !== before.path) {
      return yield* new PageChanged({
        expected: `the page step ${index} read (${before.path}), still open for the click`,
        site,
        step: index + 1,
      });
    }
    const again = yield* tab.read(
      before.step.each,
      before.step.fields,
      termFields(before.step)
    );
    if (canonical(again) !== canonical(before.value)) {
      return yield* new NotAsAgreed({
        expected: `what step ${index} read, at the click`,
        found: "the page changed it before the click",
        site,
        step: index + 1,
      });
    }
  });

/**
 * Everything checked at the commit, before it acts: a click reaches its target, the page is as its
 * preview read it, then the approval is spent once (so a button covered by then or a page that changed
 * does not use it up). Reaching the target can wait for a banner to go, so the page is read after
 * it, and nothing may wait between that and the click.
 */
export const atTheClick = (
  tab: Tab,
  site: string,
  index: number,
  before: ReadBefore | undefined,
  reached: Effect.Effect<void, PageChanged | BrowserFailed>,
  spendOnce: Effect.Effect<boolean, SiteUnavailable | NotAllowed> | undefined
) =>
  Effect.gen(function* click() {
    const target = yield* Effect.result(reached);
    if (before !== undefined) {
      yield* sameAtTheClick(tab, site, before, index);
    }
    yield* Effect.fromResult(target);
    if (spendOnce !== undefined && !(yield* spendOnce)) {
      return yield* new NotAllowed({
        reason:
          "this approved write already ran once; nothing was done again. Ask the person again for another",
        site,
      });
    }
  });
