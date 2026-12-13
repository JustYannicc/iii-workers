// iii's storage worker, as far as the hub uses it: its functions and its failures in the hub's
// words. https://github.com/iii-hq/workers/tree/main/storage
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { CallFailed } from "iii-effect/contract";

import { Refused } from "./model.ts";
import { StoredFile } from "./operations.ts";

export const headObject = defineFunction({
  description: "An object's type, size and etag (iii's storage worker).",
  id: "storage::headObject",
  input: StoredFile,
  output: Schema.Struct({
    content_type: Schema.String,
    etag: Schema.String,
    size: Schema.Int,
  }),
});
export const getObject = defineFunction({
  description: "Read an object (iii's storage worker).",
  id: "storage::getObject",
  input: StoredFile,
  output: Schema.Struct({ body_base64: Schema.String, etag: Schema.String }),
});
export const putObject = defineFunction({
  description: "Write an object (iii's storage worker).",
  id: "storage::putObject",
  input: Schema.Struct({
    body_base64: Schema.String,
    bucket: Schema.String,
    content_type: Schema.String,
    key: Schema.String,
  }),
  output: Schema.Struct({ etag: Schema.String, size: Schema.Int }),
});
export const listObjects = defineFunction({
  description: "Objects under a prefix (iii's storage worker).",
  id: "storage::listObjects",
  input: Schema.Struct({
    bucket: Schema.String,
    cursor: Schema.NullOr(Schema.String),
    limit: Schema.Int,
    prefix: Schema.String,
  }),
  output: Schema.Struct({
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    objects: Schema.Array(
      Schema.Struct({ key: Schema.String, last_modified: Schema.String })
    ),
  }),
});
export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: StoredFile,
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

export const STORAGE = "storage";

/** A failed call to the storage worker, in the model's words. */
export const refusedBy = (failed: CallFailed) =>
  new Refused({
    backend: STORAGE,
    reason:
      failed.code === "function_not_found"
        ? "iii's storage worker is not on this engine: add it (iii call compose::add worker=storage)"
        : `${failed.code}: ${failed.message}`.slice(0, 300),
  });
