// Whether a check has opened its site yet. A turn the account's pace refuses before that is a check
// that was not made. One refused after it cut the check off halfway.
import { Context, Effect } from "effect";
import { constUndefined } from "effect/Function";

import type { Tab } from "./browser.ts";

export interface Visit {
  /** A page of the site was asked for, whether or not it came. */
  opened: boolean;
}

/** The check a tab is opened for, where one keeps count of it (missed.ts); gate.ts notes on it. */
export const CurrentVisit = Context.Reference<Visit | undefined>(
  "web-sessions/CurrentVisit",
  { defaultValue: constUndefined }
);

/** The tab, noting on `visit` that it was sent to a page. */
export const noting = (tab: Tab, visit: Visit): Tab => ({
  ...tab,
  go: (url, mode) =>
    Effect.suspend(() => {
      visit.opened = true;
      return tab.go(url, mode);
    }),
});
