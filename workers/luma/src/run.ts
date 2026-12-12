// One run on luma.com through web-sessions, and reading what it returns: text, records, lists.
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { run, SiteUnavailable } from "web-sessions/contracts";

import { UnexpectedPage } from "./contracts.ts";
import { luma } from "./site.ts";

type RunInput = Parameters<typeof luma.run>[0];

/**
 * An action's run, with time for its whole worst case: a turn at the account's pace, the dialog,
 * checkout and Luma taking it. Its own failure to answer is the caller's to read.
 */
export const actOn = (input: RunInput) =>
  call(run, { ...input, site: luma.site.id }, { timeout: "3 minutes" });

/**
 * One run that changes nothing, with time for web-sessions' own wait for the account's turn (30 s)
 * and a page load; web-sessions not answering is the site being unavailable.
 */
export const runOn = (input: RunInput) =>
  call(run, { ...input, site: luma.site.id }, { timeout: "90 seconds" }).pipe(
    Effect.catchTag("CallFailed", ({ message }) =>
      Effect.fail(
        new SiteUnavailable({
          reason: `web-sessions did not answer: ${message}`,
          site: luma.site.id,
        })
      )
    )
  );

export const who = (account: string | undefined) =>
  account === undefined ? {} : { account };

/** What web-sessions returns from a run's reads, by each step's `as`. */
type Results = (typeof run.output.Type)["results"];

/** One field a read returns: the page's text, or nothing when it held none there. */
export const Said = Schema.optionalKey(Schema.NullOr(Schema.String));

/** A run's reads, parsed with this worker's schema for them; anything else is UnexpectedPage. */
export const parse =
  <S extends Schema.Top>(schema: S, what: string) =>
  (
    results: Results
  ): Effect.Effect<S["Type"], UnexpectedPage, S["DecodingServices"]> =>
    Schema.decodeUnknownEffect(schema)(results).pipe(
      Effect.mapError(() => new UnexpectedPage({ what }))
    );

/** Text as the page said it, trimmed; null when it said nothing. */
export const said = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
};
