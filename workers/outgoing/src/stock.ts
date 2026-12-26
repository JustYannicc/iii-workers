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
      meta: Schema.Struct({
        created_at: Schema.Int,
        // Which harness runs it. Absent on a session made without saying so.
        harness: Schema.optionalKey(Schema.String),
      }),
    })
  ),
});

const Messages = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      entry_id: Schema.String,
      message: Schema.optionalKey(
        Schema.Struct({
          content: Schema.optionalKey(Schema.Array(Schema.Json)),
          details: Schema.optionalKey(Schema.Json),
          function_call_id: Schema.optionalKey(Schema.String),
          // On an answer: the function that was really called.
          function_id: Schema.optionalKey(Schema.String),
          is_error: Schema.optionalKey(Schema.Boolean),
          role: Schema.String,
          timestamp: Schema.Int,
        })
      ),
    })
  ),
});

/**
 * A page of steps, oldest first: the newest, or those before an entry. A run of calls is one step,
 * of which the last call and its results come whole and earlier ones without what they hold.
 */
export const tailOfMessages = defineFunction({
  description: "The end of a session's conversation (iii's session-manager).",
  id: "session::messages-tail",
  input: Schema.Struct({
    before_entry_id: Schema.optionalKey(Schema.String),
    include_custom: Schema.Boolean,
    include_image_data: Schema.Boolean,
    limit: Schema.Int,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    ...Messages.fields,
    has_more: Schema.Boolean,
    oldest_entry_id: Schema.optionalKey(Schema.String),
  }),
});

/** Entries of a conversation by their ids, whole. */
export const wholeMessages = defineFunction({
  description: "Entries of a session's conversation (iii's session-manager).",
  id: "session::messages-range",
  input: Schema.Struct({
    entry_ids: Schema.Array(Schema.String),
    include_image_data: Schema.Boolean,
    session_id: Schema.String,
  }),
  output: Messages,
});

/** The browser's tabs, everybody's. */
export const listTabs = defineFunction({
  description: "The browser's open tabs (iii's browser worker).",
  id: "browser::sessions::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    sessions: Schema.Array(
      Schema.Struct({
        // What agents may do with it. Absent in a browser that does not keep it.
        agents: Schema.optionalKey(Schema.String),
        // Whether a person ever changed that. Absent in a browser that does not keep it.
        agents_changed: Schema.optionalKey(Schema.Boolean),
        created_ms: Schema.Int,
        // What it waits for a person to do, such as signing in. Absent in a browser without that.
        handoffs: Schema.optionalKey(Schema.Array(Schema.Json)),
        session_id: Schema.String,
        url: Schema.String,
      })
    ),
  }),
});

export const takeScreenshot = defineFunction({
  description: "A picture of a tab's page (iii's browser worker).",
  id: "browser::screenshot",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    content: Schema.Array(
      Schema.Struct({
        data: Schema.optionalKey(Schema.String),
        mime: Schema.optionalKey(Schema.String),
        type: Schema.String,
      })
    ),
    details: Schema.Struct({ session_id: Schema.String, url: Schema.String }),
  }),
});

export const listDownloads = defineFunction({
  description: "What was downloaded in a tab (iii's browser worker).",
  id: "browser::downloads::list",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    downloads: Schema.Array(
      Schema.Struct({
        file_name: Schema.String,
        guid: Schema.String,
        received_bytes: Schema.Int,
        started_ms: Schema.Int,
        state: Schema.String,
        url: Schema.String,
      })
    ),
  }),
});

export const readDownload = defineFunction({
  description: "A downloaded file (iii's browser worker).",
  id: "browser::download",
  input: Schema.Struct({ guid: Schema.String, session_id: Schema.String }),
  output: Schema.Struct({ data: Schema.String }),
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
