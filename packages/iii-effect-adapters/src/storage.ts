// iii's storage worker as our workers call it: the functions most of them use, with the fields it
// takes and answers since 0.2.11. A field of its answer that nobody here reads is left out.
// https://github.com/iii-hq/workers/tree/main/storage
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Place = { bucket: Schema.String, key: Schema.String };

/** Up to 10 MiB at once: a longer object is read in pieces, or through `presignUrl`. */
export const getObject = defineFunction({
  description:
    "Read an object, or a piece of it, base64 (iii's storage worker).",
  id: "storage::getObject",
  input: Schema.Struct({
    ...Place,
    length: Schema.optionalKey(Schema.Int),
    offset: Schema.optionalKey(Schema.Int),
  }),
  output: Schema.Struct({
    body_base64: Schema.String,
    content_type: Schema.String,
    etag: Schema.String,
    /** How many bytes this answer holds, and where they start; `size` is the whole object's. */
    length: Schema.Int,
    offset: Schema.Int,
    size: Schema.Int,
  }),
});

/** Up to 10 MiB, decoded: a longer one goes up through `presignUrl`. */
export const putObject = defineFunction({
  description: "Write an object, base64 (iii's storage worker).",
  id: "storage::putObject",
  input: Schema.Struct({
    ...Place,
    body_base64: Schema.String,
    content_type: Schema.String,
  }),
  output: Schema.Struct({ etag: Schema.String, size: Schema.Int }),
});

export const headObject = defineFunction({
  description:
    "An object's size, type, version and age, without its bytes (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct(Place),
  output: Schema.Struct({
    content_type: Schema.String,
    etag: Schema.String,
    last_modified: Schema.String,
    metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    size: Schema.Int,
  }),
});

export const listObjects = defineFunction({
  description:
    "The objects under a prefix, a page at a time (iii's storage worker).",
  id: "storage::listObjects",
  input: Schema.Struct({
    bucket: Schema.String,
    cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    limit: Schema.Int,
    prefix: Schema.String,
  }),
  output: Schema.Struct({
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    objects: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        last_modified: Schema.String,
        size: Schema.Int,
      })
    ),
  }),
});

/** `deleted` is false when there was no such object. */
export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct(Place),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

/** The address opens the object without signing in until it expires: never log or answer it. */
export const presignUrl = defineFunction({
  description:
    "A signed address to read or write one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    ...Place,
    content_type: Schema.optionalKey(Schema.String),
    expires_in_seconds: Schema.Int,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});
