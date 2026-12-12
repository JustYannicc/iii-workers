// What a service worker imports (`web-sessions/site`) to act on its website as an account:
// describe the site once, register it when the worker starts, run steps, call endpoints.
// The service worker is never given a session, a cookie or a password.
import { Effect, Layer, Ref, Schedule, Schema } from "effect";
import { call } from "iii-effect";

import { approvedIntent, Issued } from "./approval.ts";
import type {
  ApprovedIntent,
  ApprovedWrite,
  PersonApproval,
  WritesFor,
} from "./approval.ts";
import {
  CONTRACT,
  download,
  json,
  NotAllowed,
  register,
  run,
} from "./contracts.ts";
import type { Site } from "./contracts.ts";

export {
  Failure,
  MaybeDone,
  NeedsPerson,
  NotAllowed,
  NotAllowedCode,
  NotAsAgreed,
  PageChanged,
  RouteUnavailable,
  SiteUnavailable,
  TooFast,
  UnknownSite,
} from "./contracts.ts";
export type { Field, Intent, Site, Step, Target } from "./contracts.ts";
export type {
  ApprovedIntent,
  ApprovedWrite,
  PersonApproval,
  WritesFor,
} from "./approval.ts";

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
  run: (
    input: Omit<typeof run.input.Type, "site" | "intent"> & {
      /** A read, a write to show the person, or one `approvedWrite` built: never an approval by hand. */
      readonly intent:
        | "read"
        | { readonly write: string; readonly approved?: undefined }
        | ApprovedIntent;
    }
  ) =>
    Effect.suspend(() => {
      const { intent } = input;
      if (intent === "read" || intent.approved === undefined) {
        return call(run, {
          ...input,
          intent: intent === "read" ? intent : { write: intent.write },
          site: site.id,
        });
      }
      // An approval the kit did not build (one made by hand, or a run's own answer passed back).
      if (!(Issued in intent)) {
        return Effect.fail(
          new NotAllowed({
            reason:
              "a write's approval is built with approvedWrite from what the person approved, never by hand",
            site: site.id,
          })
        );
      }
      return call(run, {
        ...input,
        intent: { approved: intent.approved, write: intent.write },
        site: site.id,
      });
    }),

  /** One of the site's own JSON endpoints, as the account (or a visitor), with no page. */
  json: (input: Omit<typeof json.input.Type, "site">) =>
    call(json, { ...input, site: site.id }),

  /** A file the site's pages offer (a ticket's PDF, a receipt), as base64. */
  download: (input: Omit<typeof download.input.Type, "site">) =>
    call(download, { ...input, site: site.id }),

  /**
   * The intent of a write that goes ahead only if the page shows exactly the facts the person
   * approved: `shows`, by preview, rebuilt from the spend or send function's own arguments, with
   * the same steps and words as the preview run. A spend needs one preview that names the total
   * the person pays, carried in `shows`. web-sessions proves only that the page showed these
   * facts in this run: the handler calls `requirePersonApproval` first (person-approval), or the
   * write is not protected.
   */
  approvedWrite: (
    writes: WritesFor,
    approval: PersonApproval,
    input: ApprovedWrite
  ) => approvedIntent(site.id, writes, approval, input),

  /** Decode one result with the service worker's own schema; a mismatch is UnexpectedPage. */
  as:
    <S extends Schema.Top>(schema: S, what: string) =>
    (
      value: unknown
    ): Effect.Effect<S["Type"], UnexpectedPage, S["DecodingServices"]> =>
      Schema.decodeUnknownEffect(schema)(value).pipe(
        Effect.mapError(() => new UnexpectedPage({ site: site.id, what }))
      ),

  /**
   * Registers the site when the worker starts; repeated every 5 seconds until web-sessions
   * answers. Why it is not answering is logged once, and again only when the reason changes.
   */
  registered: Layer.effectDiscard(
    Effect.gen(function* registering() {
      const said = yield* Ref.make("");
      return yield* call(register, { ...site, contract: CONTRACT }).pipe(
        Effect.tapError((failure) =>
          Ref.getAndSet(said, failure.message).pipe(
            Effect.flatMap((before) =>
              before === failure.message
                ? Effect.void
                : Effect.logWarning(
                    `web-sessions is not answering yet: ${failure.message}`
                  )
            )
          )
        ),
        Effect.retry({
          schedule: Schedule.spaced("5 seconds"),
          while: (failure) =>
            failure._tag === "CallFailed" || failure._tag === "SiteUnavailable",
        }),
        Effect.catchTag("NotAllowed", ({ message }) => Effect.logError(message))
      );
    }).pipe(Effect.forkScoped)
  ),

  site,
});
