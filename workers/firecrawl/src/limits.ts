// What every request this worker sends shares: how pages are read, how long Firecrawl may take,
// and the caps settings put on what a call may spend.
import { Effect } from "effect";

import { TooManyPages } from "./contracts.ts";
import type { CappedBy } from "./contracts.ts";
import { settings } from "./settings.ts";

/** Each page's main content as Markdown, the one form this worker reads pages in. */
export const MARKDOWN = {
  formats: [{ type: "markdown" }],
  onlyMainContent: true,
};

/**
 * How long Firecrawl may work on a search or a scrape, in milliseconds. Connect gives up on a
 * request after 30 seconds; Firecrawl stopping first means a slow page fails with its answer, and
 * the caller does not retry a call that Firecrawl finished and charged for.
 */
export const FIRECRAWL_TIMEOUT_MS = 25_000;

/** Fail with `TooManyPages` when `asked` is above the cap the setting `setting` holds. */
export const atMost = (asked: number, setting: CappedBy) =>
  Effect.gen(function* atMostCheck() {
    const most = (yield* settings.get)[setting];
    if (asked > most) {
      return yield* new TooManyPages({ asked, most, setting });
    }
    return asked;
  });
