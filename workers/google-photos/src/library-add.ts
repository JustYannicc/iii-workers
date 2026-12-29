// https://developers.google.com/photos/library/guides/upload-media
// https://developers.google.com/photos/library/reference/rest/v1/mediaItems/batchCreate
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import {
  BackendFailed,
  BackendId,
  LibraryRefused,
  LibraryUnavailable,
  NotOffered,
  OutcomeUnknown,
} from "photos/shapes";

import type { contracts } from "./library-contracts.ts";
import { asLibrary } from "./library-failures.ts";
import { GoogleItem } from "./library-shapes.ts";
import { library } from "./service.ts";

type Input = typeof contracts.add.input.Type;

// A single whole-object read. Storage caps this at 10 MiB, as does inline FileInput.
export const getObject = defineFunction({
  description: "Read one complete media file from iii storage.",
  id: "storage::getObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({
    body_base64: Schema.String,
    content_type: Schema.String,
    length: Schema.Int,
    offset: Schema.Int,
    size: Schema.Int,
  }),
});

const refused = (reason: string) => new LibraryRefused({ reason });
const mediaType = /^(?:image|video)\/[a-z0-9][a-z0-9.+-]{0,126}$/u;
const maxBytes = 10 * 1024 * 1024;

const readFile = Effect.fnUntraced(function* readFile(file: Input["file"]) {
  if ("base64" in file) {
    return { ...file, size: undefined };
  }
  const stored = yield* call(getObject, file).pipe(
    Effect.mapError(
      () =>
        new BackendFailed({
          code: "storage_read_failed",
          reason:
            "Storage could not return the whole file. Check access and the 10 MiB limit.",
        })
    )
  );
  if (stored.offset !== 0 || stored.length !== stored.size) {
    return yield* refused("Storage returned only part of the file.");
  }
  return {
    base64: stored.body_base64,
    content_type: stored.content_type,
    size: stored.size,
  };
});

const upload = Effect.fnUntraced(function* upload(
  account: string,
  file: Input["file"]
) {
  const { base64, content_type, size } = yield* readFile(file);
  const type = content_type.toLowerCase();
  if (!mediaType.test(type)) {
    return yield* refused("The file needs an image or video media type.");
  }
  const bytes = Buffer.from(base64, "base64");
  if (
    bytes.length === 0 ||
    bytes.length > maxBytes ||
    bytes.toString("base64") !== base64 ||
    (size !== undefined && bytes.length !== size)
  ) {
    return yield* refused("Expected a complete base64 file of at most 10 MiB.");
  }

  // Only batchCreate can change the library. A failed upload leaves nothing to look up.
  return yield* library
    .send({
      account,
      bytes: { base64, content_type: "application/octet-stream" },
      headers: {
        "x-goog-upload-content-type": type,
        "x-goog-upload-protocol": "raw",
      },
      method: "POST",
      path: "/v1/uploads",
      // It answers a token and adds nothing to the library, so without an answer there is nothing to look
      // for, and a second upload does no harm: a token no item is created from runs out after a day.
      reads: true,
    })
    .pipe(
      library.as(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~+/=-]+$/u))
      ),
      asLibrary("photo")
    );
});

const Created = Schema.Struct({
  newMediaItemResults: Schema.Tuple([
    Schema.Struct({
      mediaItem: Schema.optionalKey(GoogleItem),
      status: Schema.Struct({ code: Schema.optionalKey(Schema.Int) }),
      uploadToken: Schema.String,
    }),
  ]),
});

const uncertain = () =>
  new OutcomeUnknown({
    reason: "Google did not confirm exactly one media item for this upload.",
  });

// A 207 also reaches here. Inspect the result for this token, never echo Google's message.
// google.rpc.Status omits the default code (OK) in JSON.
const createdItem = (token: string, answer: typeof Created.Type) => {
  const [result] = answer.newMediaItemResults;
  if (result.uploadToken !== token) {
    return Effect.fail(uncertain());
  }
  const { mediaItem, status } = result;
  if (mediaItem !== undefined) {
    return (status.code ?? 0) === 0 && Schema.is(BackendId)(mediaItem.id)
      ? Effect.succeed(mediaItem)
      : Effect.fail(uncertain());
  }
  // Invalid argument, missing resource, permission, precondition, range or sign-in.
  switch (status.code ?? 0) {
    case 3:
    case 5:
    case 7:
    case 9:
    case 11:
    case 16: {
      return Effect.fail(refused("Google refused the media item."));
    }
    case 8: {
      return Effect.fail(
        new LibraryUnavailable({
          reason: "Google's upload quota is exhausted.",
        })
      );
    }
    default: {
      return Effect.fail(uncertain());
    }
  }
};

const createBody = (input: Input, uploadToken: string) => {
  const simpleMediaItem = { fileName: input.filename, uploadToken };
  const item =
    input.description === undefined
      ? { simpleMediaItem }
      : { description: input.description, simpleMediaItem };
  return { newMediaItems: [item] };
};

export const addItem = Effect.fnUntraced(function* addItem(input: Input) {
  if (input.location !== undefined || input.taken_at !== undefined) {
    return yield* new NotOffered({
      capability: "setting location or capture time during an upload",
      why: "not_in_api",
      route:
        "supply a file with the intended metadata already embedded and omit both overrides",
    });
  }
  if (
    !input.filename.trim() ||
    !/^.{1,255}$/su.test(input.filename) ||
    !/^.{0,999}$/su.test(input.description ?? "")
  ) {
    return yield* refused(
      "Use a file name of 1–255 characters and a description shorter than 1000 characters."
    );
  }
  const account =
    input.account ?? (yield* library.find().pipe(asLibrary("photo"))).account;
  const token = yield* upload(account, input.file);
  const answer = yield* library
    .send({
      account,
      body: createBody(input, token),
      method: "POST",
      path: "/v1/mediaItems:batchCreate",
    })
    .pipe(library.as(Created), asLibrary("photo", { write: true }));
  return yield* createdItem(token, answer);
});
