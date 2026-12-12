// What a service worker imports (`web-sessions/site`) to act on its website as an account:
// describe the site once, register it when the worker starts, run steps, call endpoints.
// The service worker is never given a session, a cookie or a password.
import { Effect, Layer, Schedule, Schema } from "effect";
import { call } from "iii-effect";

import { CONTRACT, download, json, register, run } from "./contracts.ts";
import type { Site } from "./contracts.ts";

export {
  Failure,
  NeedsPerson,
  NotAllowed,
  NotAsAgreed,
  PageChanged,
  RouteUnavailable,
  SiteUnavailable,
  TooFast,
  UnknownSite,
} from "./contracts.ts";
export type { Field, Intent, Site, Step, Target } from "./contracts.ts";

/** A result that is not what the service worker expected: its schema or the site changed. */
export class UnexpectedPage extends Schema.TaggedError<UnexpectedPage>()(
  "UnexpectedPage",
  {
    site: Schema.String,
    what: Schema.String,
  }
) {
  override get message() {
    return `${this.site}: ${this.what} did not have the expected shape`;
  }
}

export const defineSite = (site: Site) => ({
  /**
   * One account's run (or a visitor's, with `guest`): the steps in a private tab, the results of
   * its read and json steps under their names. `intent` says whether it changes anything; a
   * write says exactly what, and the service worker's own function must be a write too.
   */
  run: (input: Omit<typeof run.input.Type, "site">) =>
    call(run, { ...input, site: site.id }),

  /** One of the site's own JSON endpoints, as the account (or a visitor), with no page. */
  json: (input: Omit<typeof json.input.Type, "site">) =>
    call(json, { ...input, site: site.id }),

  /** A file the site's pages offer (a ticket's PDF, a receipt), as base64. */
  download: (input: Omit<typeof download.input.Type, "site">) =>
    call(download, { ...input, site: site.id }),

  /** Decode one result with the service worker's own schema; a mismatch is UnexpectedPage. */
  as:
    <S extends Schema.Top>(schema: S, what: string) =>
    (
      value: unknown
    ): Effect.Effect<S["Type"], UnexpectedPage, S["DecodingServices"]> =>
      Schema.decodeUnknownEffect(schema)(value).pipe(
        Effect.mapError(() => new UnexpectedPage({ site: site.id, what }))
      ),

  /** Registers the site when the worker starts; repeated until web-sessions answers. */
  registered: Layer.effectDiscard(
    call(register, { ...site, contract: CONTRACT }).pipe(
      Effect.tapError((failure) =>
        Effect.logWarning(
          `web-sessions is not answering yet: ${failure.message}`
        )
      ),
      Effect.retry({
        schedule: Schedule.spaced("5 seconds"),
        while: (failure) =>
          failure._tag === "CallFailed" || failure._tag === "SiteUnavailable",
      }),
      Effect.catchTag("NotAllowed", ({ message }) => Effect.logError(message)),
      Effect.forkScoped
    )
  ),

  site,
});
