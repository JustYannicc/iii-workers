// A user's photo. Google carries it as base64 text inside JSON, so it travels through connect as
// any other answer. https://developers.google.com/workspace/admin/directory/reference/rest/v1/users.photos
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import { asks, showsWhole } from "./asks.ts";
import { deletePhotoLine, setPhotoLine } from "./lines/people.ts";
import {
  account,
  act,
  ask,
  DIRECTORY,
  Done,
  Failure,
  Key,
  reads,
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { onUser, theUser } from "./there.ts";

const GooglePhoto = Schema.Struct({
  height: Schema.optionalKey(Schema.Int),
  mimeType: Schema.optionalKey(Schema.String),
  photoData: Schema.String,
  width: Schema.optionalKey(Schema.Int),
});

const Photo = Schema.Struct({
  data: Schema.String.annotate({ description: "The image, base64." }),
  height: Schema.NullOr(Schema.Int),
  mime_type: Schema.NullOr(Schema.String),
  width: Schema.NullOr(Schema.Int),
});

// The most base64 accepted: about 3 MB of image. Google shrinks every photo to 96x96 anyway.
const MOST_DATA = 4_000_000;

export const getPhoto = defineFunction({
  title: "Show a user's photo",
  ...reads,
  description: "Reads a user's photo, as Google keeps it (96x96).",
  error: Failure,
  id: "google-admin::users::photos::get",
  input: Schema.Struct({ account, user: Key }),
  output: Photo,
});

export const setPhoto = defineFunction({
  title: "Set a user's photo",
  ...asks(
    "google-admin::users::photos::set",
    "Sets a user's photo from a JPEG, PNG, GIF, BMP or TIFF image given as base64. Google says it keeps earlier photos in the user's own account."
  ),
  input: Schema.Struct({
    account,
    data: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9+/_-]+={0,2}$/u),
      Schema.isMaxLength(MOST_DATA)
    ).annotate({ description: "The image, base64 or base64url." }),
    mime_type: Schema.optionalKey(
      Schema.Literals(["JPEG", "PNG", "GIF", "BMP", "TIFF"])
    ),
    ...onUser,
  }).check(showsWhole(setPhotoLine)),
  output: Photo,
});
export const describeSetPhoto = describeContract(setPhoto);

export const deletePhoto = defineFunction({
  title: "Remove a user's photo",
  ...asks(
    "google-admin::users::photos::delete",
    "Removes a user's photo, for everyone. Google says it keeps earlier photos in the user's own account; google-admin::users::photos::set puts one back only from a copy, which google-admin::users::photos::get reads first."
  ),
  input: Schema.Struct({ account, ...onUser }).check(
    showsWhole(deletePhotoLine)
  ),
  output: Done,
});
export const describeDeletePhoto = describeContract(deletePhoto);

const photoAt = (user: string): Where => ({
  params: { user },
  path: `${DIRECTORY}/users/{user}/photos/thumbnail`,
});

/** Google's web-safe base64 (- _ and * or . for padding) as plain base64. */
const plain = (data: string) =>
  data.replaceAll("-", "+").replaceAll("_", "/").replaceAll(/[*.]/gu, "=");

/** Plain base64 as the web-safe form Google takes. */
const webSafe = (data: string) =>
  data.replaceAll("+", "-").replaceAll("/", "_");

const photo = (found: typeof GooglePhoto.Type) => ({
  data: plain(found.photoData),
  height: found.height ?? null,
  mime_type: found.mimeType ?? null,
  width: found.width ?? null,
});

export const photos = serve(
  implement(getPhoto, (input) =>
    ask({ account: input.account, ...photoAt(input.user) }, GooglePhoto).pipe(
      Effect.map(photo)
    )
  ),
  implement(setPhoto, (input) =>
    Effect.gen(function* set() {
      yield* requirePersonApproval(setPhoto);
      yield* takesAll(setPhoto, input);
      const { found } = yield* theUser(input);
      return yield* ask(
        {
          account: input.account,
          body: given({
            mimeType: input.mime_type,
            photoData: webSafe(input.data),
          }),
          method: "PATCH",
          ...photoAt(found.id),
        },
        GooglePhoto
      ).pipe(Effect.map(photo));
    })
  ),
  implement(deletePhoto, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deletePhoto);
      yield* takesAll(deletePhoto, input);
      const { found } = yield* theUser(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...photoAt(found.id),
      });
    })
  ),
  describing(describeSetPhoto, setPhotoLine),
  describing(describeDeletePhoto, deletePhotoLine)
);
