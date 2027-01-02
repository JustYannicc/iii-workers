/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A book the person owns, as a file any player plays: Audible's download, decrypted for the
// account's own device registration, without encoding it again, put into iii's storage. A long
// book takes minutes, so the call answers `working` after `wait_seconds`, and the same call again
// joins the download under way.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { account, Asin, Failure, marketplace } from "./shapes.ts";

export const Chapter = Schema.Struct({
  length_ms: Schema.Int,
  start_ms: Schema.Int,
  title: Schema.String,
});

export const Stored = Schema.Struct({
  bucket: Schema.String,
  key: Schema.String,
});

export const Copy = Schema.Struct({
  asin: Asin,
  authors: Schema.Array(Schema.String),
  bytes: Schema.Int,
  chapters: Schema.Array(Chapter),
  content_type: Schema.String.annotate({
    description: "audio/mp4: AAC in an M4B, chapters inside.",
  }),
  cover: Schema.optionalKey(Stored),
  file: Stored,
  narrators: Schema.Array(Schema.String),
  runtime_ms: Schema.Int,
  summary: Schema.optionalKey(Schema.String),
  title: Schema.String,
});
export type Copy = typeof Copy.Type;

export const DownloadReason = Schema.Literals([
  "not_owned",
  "not_licensed",
  "no_device",
  "unreadable",
  "unavailable",
  "too_large",
  "failed",
]);

/**
 * Why Audible refused a licence, as its `rejectionReason` says, when it is one the community
 * clients have seen (mkb79/Audible, Libation); any other is `other`. Audible's own words are never
 * passed on.
 */
export const LicenceDenial = Schema.Literals([
  "ContentEligibility",
  "RequesterEligibility",
  "GenericError",
  "CustomerThrottled",
  "other",
]);
export type LicenceDenial = typeof LicenceDenial.Type;

/**
 * Why a book could not be copied. Callers branch on `reason`; `message` is one fixed sentence per
 * case, never an address, a server's words or Audible's.
 */
export class DownloadFailed extends Schema.TaggedError<DownloadFailed>()(
  "DownloadFailed",
  {
    asin: Schema.String,
    denied: Schema.optionalKey(
      Schema.Array(LicenceDenial).annotate({
        description:
          "For not_licensed when Audible refused the licence: its reasons, such as CustomerThrottled (wait a day or two) or RequesterEligibility; other for one not known here.",
      })
    ),
    message: Schema.String,
    reason: DownloadReason,
  }
) {}

export const downloadBook = defineFunction({
  title: "Download a book",
  description:
    "Puts a playable copy of a book the person owns into iii's storage: Audible's download decrypted for their account, the same audio, with its chapters, as an M4B, and its cover. Takes minutes for a long book: it answers status working after wait_seconds, and the same call again joins the copy under way. A copy already in storage comes back at once, and a failed one is answered again for ten minutes (fresh: true tries at once). Fails with DownloadFailed: not_owned, not_licensed (Audible refused the download), no_device (connect cannot give the account's device registration), unreadable, unavailable (storage missing), too_large or failed.",
  error: Schema.Union([Failure, DownloadFailed]),
  id: "audible::book::download",
  // A copy of the person's own book into their own storage: it costs nothing and reaches nobody.
  // An agent's copy still waits for the person where the gate puts it in always_ask (README).
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      asin: Asin,
      fresh: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Copy it again even if storage has it.",
        })
      ),
      marketplace,
      wait_seconds: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 600, minimum: 0 })
        ).annotate({
          description:
            "How long to wait before answering working; the waitSeconds setting unless given.",
        })
      ),
    })
  ),
  output: Schema.Union([
    Schema.Struct({
      ...Copy.fields,
      account: Schema.String.annotate({
        description: "The account the copy is for, by its name in connect now.",
      }),
      account_id: Schema.String.annotate({
        description:
          "Connect's id of that account, which a rename keeps: what a caller keys the copy on.",
      }),
      status: Schema.Literal("done"),
    }),
    Schema.Struct({
      asin: Asin,
      elapsed_seconds: Schema.Int,
      stage: Schema.Literals(["licence", "download", "decrypt", "store"]),
      status: Schema.Literal("working"),
    }),
  ]),
});
