// A user's photo. Google carries it as base64 text inside JSON, so it travels through connect as
// any other answer. https://developers.google.com/workspace/admin/directory/reference/rest/v1/users.photos
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  DIRECTORY,
  Done,
  Failure,
  Key,
  reads,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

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
  ...reads,
  description: "Reads a user's photo, as Google keeps it (96x96).",
  error: Failure,
  id: "google-admin::users::photos::get",
  input: Schema.Struct({ account, user: Key }),
  output: Photo,
});

export const setPhoto = defineFunction({
  ...writes,
  description:
    "Sets a user's photo from a JPEG, PNG, GIF, BMP or TIFF image given as base64.",
  error: Failure,
  id: "google-admin::users::photos::set",
  input: Schema.Struct({
    account,
    data: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9+/_-]+={0,2}$/u),
      Schema.isMaxLength(MOST_DATA)
    ).annotate({ description: "The image, base64 or base64url." }),
    mime_type: Schema.optionalKey(
      Schema.Literals(["JPEG", "PNG", "GIF", "BMP", "TIFF"])
    ),
    user: Key,
  }),
  output: Photo,
});

export const deletePhoto = defineFunction({
  ...writes,
  description: "Removes a user's photo.",
  error: Failure,
  id: "google-admin::users::photos::delete",
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});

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
    ask(
      {
        account: input.account,
        body: {
          photoData: webSafe(input.data),
          ...(input.mime_type === undefined
            ? {}
            : { mimeType: input.mime_type }),
        },
        method: "PATCH",
        ...photoAt(input.user),
      },
      GooglePhoto
    ).pipe(Effect.map(photo))
  ),
  implement(deletePhoto, (input) =>
    act({ account: input.account, method: "DELETE", ...photoAt(input.user) })
  )
);
