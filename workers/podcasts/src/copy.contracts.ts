// An episode's recording in iii's storage. Apart from own.contracts.ts, which the console page loads.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { CopyFailed } from "./copy-errors.ts";
import { NoSuchEpisode } from "./episode-errors.ts";
import { FeedRefused, StoreUnavailable } from "./errors.ts";
import { EpisodeId, optional, Time } from "./shapes.ts";

export { CopyFailed } from "./copy-errors.ts";

export const EpisodeCopy = Schema.Struct({
  bytes: Schema.Int,
  content_type: Schema.String,
  expires_at: Time.annotate({
    description:
      "When the copy is deleted again. Asking for it once more puts that off.",
  }),
  file: Schema.Struct({ bucket: Schema.String, key: Schema.String }).annotate({
    description:
      "Where it is in iii's storage: storage::presignUrl gives a link to play it that ends by itself.",
  }),
  sha256: Schema.String.annotate({
    description:
      "The digest of these very bytes. A position or a clip found in them is right for them alone, since a host may send other adverts next time.",
  }),
  status: Schema.Literal("done"),
});

export const copyEpisode = defineFunction({
  description:
    "Puts one episode's recording into iii's storage, a private feed's too, so it can be played, sought in and cut without anybody seeing the address that holds the listener's key. A long one takes a while: it answers status working after wait_seconds, and the same call again joins the copy under way. A copy that is there already comes back at once.",
  error: Schema.Union([
    CopyFailed,
    FeedRefused,
    NoSuchEpisode,
    StoreUnavailable,
  ]),
  id: "podcasts::episodes::copy",
  input: Schema.Struct({
    id: EpisodeId,
    wait_seconds: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 25, minimum: 0 })),
      "How long to wait for it before answering working, 20 unless given."
    ),
  }),
  // A copy of what the person may hear, into their own storage: it costs nothing and reaches nobody.
  onBehalf: "nobody_else",
  output: Schema.Union([
    EpisodeCopy,
    Schema.Struct({
      bytes: Schema.Int.annotate({ description: "How much has come so far." }),
      status: Schema.Literal("working"),
    }),
  ]),
});
