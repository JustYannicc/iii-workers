// An episode's recording in iii's storage. Apart from own.contracts.ts, which the console page loads.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { approvalLine, asked, cutNameSized, line } from "person-approval/line";

import { CopyFailed } from "./copy-errors.ts";
import { NoSuchEpisode, NotThatEpisode } from "./episode-errors.ts";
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

const Working = Schema.Struct({
  bytes: Schema.Int.annotate({ description: "How much has come so far." }),
  status: Schema.Literal("working"),
});

const waitSeconds = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 25, minimum: 0 })),
  "How long to wait for it before answering working, 20 unless given."
);

const Failures = [
  CopyFailed,
  FeedRefused,
  NoSuchEpisode,
  StoreUnavailable,
] as const;

const COPY = "podcasts::episodes::copy";

/** The input of a copy, held to the line a person reads where a deployment asks them. */
export const copying = asked(
  Schema.Struct({
    id: EpisodeId,
    private_now: Schema.Boolean.annotate({
      description:
        "Whether its show is private, as podcasts::episodes::list has it. Nothing is copied when it is otherwise.",
    }),
    show_now: Schema.String.annotate({
      description:
        "The show's title as podcasts::episodes::list has it. Nothing is copied when it is called otherwise.",
    }),
    title_now: Schema.String.annotate({
      description:
        "The episode's title as podcasts::episodes::list has it. Nothing is copied when it is called otherwise.",
    }),
    wait_seconds: waitSeconds,
  }),
  ({ private_now, show_now, title_now }) =>
    approvalLine(
      private_now
        ? line`Download ${cutNameSized(title_now)} of the private show ${cutNameSized(show_now)} as you, into iii's storage; its host counts that as a download of yours`
        : line`Download ${cutNameSized(title_now)} of ${cutNameSized(show_now)} into iii's storage`
    )
);

export const copyEpisode = defineFunction({
  title: "Save an episode's recording",
  approvalDescribe: describeId({ id: COPY }),
  description:
    "Puts one episode's recording into iii's storage, a private feed's too, so it can be played, sought in and cut without anybody seeing the address that holds the listener's key. A long one takes a while: when it answers working, do not call it again; podcasts::episodes::copied says how far it is and gives the file. Look with that one first too, and call this only when it says none, or failed and the person wants another try: they may be asked at each call of this. One that is there already is not downloaded again, only kept longer.",
  error: Schema.Union([...Failures, NotThatEpisode]),
  id: COPY,
  input: copying.input,
  // It costs nothing and reaches no person: a private show's host sees its listener download, as it
  // does at each read of the feed. A deployment that wants the person asked first has the line above.
  onBehalf: "nobody_else",
  output: Schema.Union([EpisodeCopy, Working]),
});

/** What a person who is asked reads; approval-gate calls it. It changes nothing. */
export const describeCopyEpisode = describeContract({
  ...copyEpisode,
  input: copying.described,
});

export const copiedEpisode = defineFunction({
  title: "Check whether an episode is saved",
  description:
    "Whether an episode's recording is in iii's storage by now: the file once it is there, how much has come while podcasts::episodes::copy is at it, why the last copy failed, or none. It starts no copy, asks no host and keeps no copy longer. When it fails with storage_silent, that says nothing of the copy: look again.",
  error: Schema.Union([CopyFailed, NoSuchEpisode, StoreUnavailable]),
  id: "podcasts::episodes::copied",
  input: Schema.Struct({ id: EpisodeId, wait_seconds: waitSeconds }),
  output: Schema.Union([
    EpisodeCopy,
    Working,
    Schema.Struct({
      message: Schema.String,
      reason: Schema.String,
      status: Schema.Literal("failed"),
    }).annotate({
      description:
        "The last copy failed, at most ten minutes ago. podcasts::episodes::copy tries again.",
    }),
    Schema.Struct({ status: Schema.Literal("none") }).annotate({
      description:
        "There is no copy and none under way: never asked for, over by now, or cut off by a restart.",
    }),
  ]),
  readOnly: true,
});
