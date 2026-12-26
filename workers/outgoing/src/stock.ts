// The functions of iii's own workers this one calls, as far as it uses them: session-manager for a
// chat's attachments, storage for the bucket.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const At = { bucket: Schema.String, key: Schema.String };

/** Null when the session has no such attachment. It never looks in another session. */
export const getAttachment = defineFunction({
  description: "One attachment of a session (iii's session-manager).",
  id: "session::get-attachment",
  input: Schema.Struct({
    attachment_id: Schema.String,
    include_data: Schema.Boolean,
    session_id: Schema.String,
  }),
  output: Schema.NullOr(
    Schema.Struct({
      attachment: Schema.Struct({
        attachment_id: Schema.String,
        created_at: Schema.Int,
        mime: Schema.String,
        name: Schema.String,
        session_id: Schema.String,
        sha256: Schema.String,
        size: Schema.Int,
      }),
      data: Schema.NullOr(Schema.String),
    })
  ),
});

/** Null for a session that does not exist. */
export const getSession = defineFunction({
  description: "One session's record (iii's session-manager).",
  id: "session::get",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      // Which harness runs it. Absent on a session made without saying so.
      meta: Schema.Struct({ harness: Schema.optionalKey(Schema.String) }),
    })
  ),
});

/** The newest steps, oldest first. The last call and its results come whole, earlier ones cut. */
export const tailOfMessages = defineFunction({
  description: "The end of a session's conversation (iii's session-manager).",
  id: "session::messages-tail",
  input: Schema.Struct({
    include_custom: Schema.Boolean,
    include_image_data: Schema.Boolean,
    limit: Schema.Int,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        message: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(Schema.Array(Schema.Json)),
            function_call_id: Schema.optionalKey(Schema.String),
            role: Schema.String,
          })
        ),
      })
    ),
  }),
});

export const listObjects = defineFunction({
  description: "Objects in a bucket (iii's storage worker).",
  id: "storage::listObjects",
  input: Schema.Struct({
    bucket: Schema.String,
    cursor: Schema.optionalKey(Schema.String),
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

export const presignUrl = defineFunction({
  description: "A signed address for one object (iii's storage worker).",
  id: "storage::presignUrl",
  input: Schema.Struct({
    ...At,
    content_type: Schema.optionalKey(Schema.String),
    expires_in_seconds: Schema.Int,
    method: Schema.Literals(["GET", "PUT"]),
  }),
  output: Schema.Struct({ expires_at: Schema.String, url: Schema.String }),
});

export const copyObject = defineFunction({
  description: "Copy an object (iii's storage worker).",
  id: "storage::copyObject",
  input: Schema.Struct({
    ...At,
    content_type: Schema.String,
    metadata: Schema.Record(Schema.String, Schema.String),
    source_bucket: Schema.String,
    source_key: Schema.String,
  }),
  output: Schema.Struct({ size: Schema.Int }),
});

export const headObject = defineFunction({
  description: "An object's metadata (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct(At),
  output: Schema.Struct({
    content_type: Schema.String,
    metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    size: Schema.Int,
  }),
});

export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct(At),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
