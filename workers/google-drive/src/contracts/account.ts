// The account as a whole: who and how much space, its apps, what changed, and long operations.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, Id, Limit, NextPage } from "./common.ts";
import { File } from "./files.ts";

const Bytes = Schema.NullOr(Schema.String).annotate({
  description: "Bytes, as text (Drive's numbers can pass 2^53).",
});

export const getAbout = defineFunction({
  title: "Show the Drive account and its space",
  ...reads,
  description:
    "Reads who a Google Drive account belongs to, how much space it has and uses, and whether it may create shared drives.",
  error: Failure,
  id: "google-drive::about::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    can_create_drives: Schema.Boolean,
    max_upload_size: Bytes,
    storage: Schema.Struct({
      limit: Bytes.annotate({
        description: "Null when the space is unlimited.",
      }),
      usage: Bytes,
      usage_in_drive: Bytes,
      usage_in_trash: Bytes,
    }),
    user: Schema.Struct({
      email: Schema.NullOr(Schema.String),
      name: Schema.NullOr(Schema.String),
      permission_id: Schema.NullOr(Schema.String),
    }),
  }),
});

export const App = Schema.Struct({
  authorized: Schema.Boolean,
  id: Schema.String,
  installed: Schema.Boolean,
  name: Schema.String,
  object_type: Schema.NullOr(Schema.String),
  primary_mime_types: Schema.Array(Schema.String),
  product_url: Schema.NullOr(Schema.String),
  secondary_mime_types: Schema.Array(Schema.String),
  supports_create: Schema.Boolean,
});

export const listApps = defineFunction({
  title: "List apps connected to Drive",
  ...reads,
  description:
    "Lists the apps connected to a Google Drive account, optionally only those that open some file types.",
  error: Failure,
  id: "google-drive::apps::list",
  input: Schema.Struct({
    account,
    extensions: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Such as pdf, docx.",
      })
    ),
    mime_types: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  output: Schema.Struct({
    apps: Schema.Array(App),
    default_app_ids: Schema.Array(Schema.String).annotate({
      description: "The person's default apps, lowest priority first.",
    }),
  }),
});

export const getApp = defineFunction({
  title: "Show an app connected to Drive",
  ...reads,
  description: "Reads one app connected to a Google Drive account.",
  error: Failure,
  id: "google-drive::apps::get",
  input: Schema.Struct({ account, id: Id }),
  output: App,
});

const DriveScope = Schema.optionalKey(
  Id.annotate({ description: "A shared drive; My Drive unless given." })
);

export const startChanges = defineFunction({
  title: "Mark a starting point for changes",
  ...reads,
  description:
    "Answers the page token from which google-drive::changes::list reports what changes from now on in a Google Drive account or one shared drive.",
  error: Failure,
  id: "google-drive::changes::start",
  input: Schema.Struct({ account, drive_id: DriveScope }),
  output: Schema.Struct({ page_token: Schema.String }),
});

export const listChanges = defineFunction({
  title: "List what changed",
  ...reads,
  description:
    "Lists what changed in a Google Drive account (shared drives included) or one shared drive since a page token from google-drive::changes::start. Keep new_start_page_token for the next time.",
  error: Failure,
  id: "google-drive::changes::list",
  input: Schema.Struct({
    account,
    drive_id: DriveScope,
    include_removed: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Also files that were removed or no longer shared; true unless given.",
      })
    ),
    limit: Schema.optionalKey(Limit(1000, "100")),
    page_token: Schema.String,
  }),
  output: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({
        drive_id: Schema.NullOr(Schema.String),
        file: Schema.NullOr(File),
        file_id: Schema.NullOr(Schema.String),
        removed: Schema.Boolean,
        time: Schema.String,
        type: Schema.String.annotate({ description: "file or drive." }),
      })
    ),
    new_start_page_token: Schema.NullOr(Schema.String).annotate({
      description: "On the last page: where to start next time.",
    }),
    next_page_token: NextPage,
  }),
});

export const getOperation = defineFunction({
  title: "Check a long-running task",
  ...reads,
  description:
    "Reads the state of a long-running Drive operation, by the name Drive answered when it started.",
  error: Failure,
  id: "google-drive::operations::get",
  input: Schema.Struct({ account, name: Id }),
  output: Schema.Struct({
    done: Schema.Boolean,
    error: Schema.NullOr(
      Schema.Struct({ code: Schema.Int, message: Schema.String })
    ),
    name: Schema.String,
  }),
});
