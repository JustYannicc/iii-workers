import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";
import { LibraryRefused, LibraryUnavailable, Shown } from "photos/shapes";

import { service } from "./service.ts";

export class MediaUnavailable extends Schema.TaggedError<MediaUnavailable>()(
  "MediaUnavailable",
  { why: Schema.Literals(["not_picked", "wrong_type", "not_ready"]) }
) {
  override get message() {
    return {
      not_picked:
        "This session does not contain the item. List the selection again.",
      wrong_type: "Use the photo or video type returned for this item.",
      not_ready: "Google has not made the video available for download yet.",
    }[this.why];
  }
}

const dimension = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0)));

export const downloadMedia = defineFunction({
  title: "Save a photo's file",
  ...writes,
  onBehalf: "nobody_else",
  description:
    "Copies one picked or app-created item into the configured storage bucket. For a picked item give its session_id before ending the session. For a library item omit session_id. Optional width and height bound a photo preview. Leave both out for a full download. Videos require type VIDEO and no dimensions.",
  error: Schema.Union([service.Failure, MediaUnavailable]),
  id: "google-photos::media::download",
  input: takesOnly(
    Schema.Struct({
      account: service.account,
      id: Schema.NonEmptyString.annotate({
        description: "The item id from media::list or library-items::get.",
      }),
      session_id: Schema.optionalKey(Id),
      source: Schema.Literals(["picked", "library"]),
      type: Schema.Literals(["PHOTO", "VIDEO"]),
      height: dimension,
      width: dimension,
    }).check(
      Schema.makeFilter(
        (input) => input.source === "picked" || Schema.is(Id)(input.id),
        { expected: "a Library item id" }
      ),
      Schema.makeFilter(
        (input) =>
          (input.source === "picked") === (input.session_id !== undefined),
        { expected: "session_id for a picked item only" }
      ),
      Schema.makeFilter(
        (input) =>
          input.type === "PHOTO" ||
          (input.height === undefined && input.width === undefined),
        { expected: "dimensions for photos only" }
      )
    )
  ),
  output: Schema.Struct({
    bucket: Schema.String,
    bytes: Schema.Int,
    content_type: Schema.String,
    key: Schema.String,
  }),
});

export const viewMedia = defineFunction({
  title: "Look at a photo",
  byNameOnly:
    "It shows a person's own photo, so a deployment says in which chats an agent may look.",
  description:
    "Shows you one photo the person picked: answers it as a picture you can see, at most 1024 pixels on its longer side, without the place, time or camera in its file. The picture goes to the company whose model you run on and stays in this chat. One photo a call, before the session ends; a video is refused. For a photo of the library use photos::view.",
  error: Schema.Union([
    service.Failure,
    MediaUnavailable,
    LibraryRefused,
    LibraryUnavailable,
  ]),
  guard: reads.guard,
  id: "google-photos::media::view",
  input: Schema.Struct({
    account: service.account,
    id: Schema.NonEmptyString.annotate({
      description: "The item id from google-photos::media::list.",
    }),
    session_id: Id,
  }),
  output: Shown,
});
