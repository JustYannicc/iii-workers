// What a service worker imports (`web-sessions/site`) to act on its website as an account:
// describe the site once, register it when the worker starts, run steps, call endpoints.
// The service worker is never given a session, a cookie or a password.
import { Effect, Layer, Ref, Schedule, Schema } from "effect";
import { call, failureName } from "iii-effect";
import type { CallOptions } from "iii-effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";

import { approvedWriteOf, wireIntent } from "./approval.ts";
import type { ApprovedWrite, KitIntent } from "./approval.ts";
import { approvedJsonOf, IssuedJson } from "./approved-json.ts";
import type { ApprovedJson, ApprovedJsonIntent } from "./approved-json.ts";
import {
  download,
  json,
  registrationContract,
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
export type { ApprovedJson, ApprovedJsonIntent } from "./approved-json.ts";
export type { ApprovedIntent, ApprovedWrite, KitIntent } from "./approval.ts";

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
      /** A read, a write to show the person, one `approvedWrite` built, or a write on the old path. */
      readonly intent: KitIntent;
    },
    /** How long to wait for web-sessions' answer, when a run's worst case is longer than the engine's default. */
    options?: CallOptions
  ) =>
    wireIntent(site.id, input.intent, input, site.origins[0]).pipe(
      Effect.flatMap((intent) =>
        call(
          run,
          { ...input, intent, site: site.id },
          // A run that says so may not act: web-sessions refuses its steps otherwise.
          { ...options, reads: input.intent === "read" }
        )
      )
    ),

  /** One of the site's own JSON endpoints, as the account (or a visitor), with no page. */
  json: (
    input:
      | Omit<typeof json.input.Type, "site" | "approved">
      | ApprovedJsonIntent
  ) => {
    if (IssuedJson in input) {
      return call(json, {
        ...input.request,
        approved: input.approved,
        nonce: input.nonce,
        site: site.id,
      });
    }
    // An approval is the kit's to attach, from approvedJson: one passed by hand is refused.
    return "approved" in input
      ? Effect.fail(
          new NotAllowed({
            reason:
              "a json write's approval is built with approvedJson, never by hand",
            site: site.id,
          })
        )
      : call(
          json,
          { ...input, site: site.id },
          { reads: input.method === "GET" }
        );
  },

  /**
   * A json write that goes only as the request the person approved: `binds` holds, by JSON
   * pointer into the body, the facts the person approved, rebuilt from the function's own
   * arguments, and `terms` which of them are the total, the recipient, what it publishes or what it
   * deletes. Built from person-approval's proof, so the handler asks the person first.
   */
  approvedJson: (proof: PersonApproved<ApprovalSpec>, input: ApprovedJson) =>
    approvedJsonOf(site.id, proof, input),

  /** A file the site's pages offer (a ticket's PDF, a receipt), as base64. */
  download: (input: Omit<typeof download.input.Type, "site">) =>
    call(download, { ...input, site: site.id }),

  /**
   * The intent of a write that goes ahead only if the page shows exactly the facts the person
   * approved: `shows`, by preview, rebuilt from the asking function's own arguments, with
   * the same steps and words as the preview run. An act reads its button words from the
   * site description instead of shows. A spend needs one preview that names the total
   * the person pays, carried in `shows`. web-sessions proves only that the page showed these
   * facts in this run: the handler calls `requirePersonApproval` first (person-approval), or the
   * write is not protected.
   */
  approvedWrite: (proof: PersonApproved<ApprovalSpec>, input: ApprovedWrite) =>
    approvedWriteOf(site, proof, input),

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
      return yield* call(register, {
        ...site,
        contract: registrationContract(site),
      }).pipe(
        Effect.tapError((failure) =>
          Ref.getAndSet(said, failureName(failure)).pipe(
            Effect.flatMap((before) =>
              before === failureName(failure)
                ? Effect.void
                : Effect.logWarning(
                    `web-sessions is not answering yet: ${failureName(failure)}`
                  )
            )
          )
        ),
        Effect.retry({
          schedule: Schedule.spaced("5 seconds"),
          while: (failure) =>
            failure._tag === "CallFailed" || failure._tag === "SiteUnavailable",
        }),
        Effect.catchTag("NotAllowed", (failure) =>
          Effect.logError(
            `web-sessions does not take ${site.id}: ${failure.code ?? failureName(failure)}`
          )
        )
      );
    }).pipe(Effect.forkScoped)
  ),

  site,
});
