// What the worker's page in the console reads and calls: every note with its versions, whoever made
// them, and bringing one back. Only the page calls these; an agent has markdown-notes::history and
// markdown-notes::restore for the same.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  BadPath,
  By,
  Commit,
  NoteExists,
  NoteNotFound,
  NotInFormat,
  RevisionNotFound,
  VaultFailures,
  Written,
} from "./failures.ts";

export const onChange = defineFunction({
  description:
    "Raised each time the vault moves to a new revision, whoever changed it. Observe it to read again; only this worker calls it.",
  id: "markdown-notes::on-change",
  input: Schema.Struct({ head: Commit }),
  output: Schema.Struct({ head: Commit }),
  private: true,
});

const Made = {
  by: By,
  name: Schema.String.annotate({
    description: "The device's name, or who else",
  }),
  time: Schema.String.annotate({ description: "As an ISO 8601 time" }),
};

const Id = Schema.String.check(Schema.isMaxLength(4096)).annotate({
  description:
    "The file it is, whatever it is called now: from markdown-notes::page::notes",
});

const KnownSchema = Schema.Struct({
  ...Made,
  deleted: Schema.Boolean,
  id: Id,
  path: Schema.String.annotate({ description: "Where it is, or was last" }),
  versions: Schema.Int,
});
export type Known = typeof KnownSchema.Type;

export const pageNotes = defineFunction({
  callers: "app",
  description:
    "Every file the vault has or had, the last changed first, with who changed it then.",
  error: Schema.Union([...VaultFailures]),
  id: "markdown-notes::page::notes",
  input: Schema.Struct({}),
  output: Schema.Struct({ notes: Schema.Array(KnownSchema) }),
  readOnly: true,
  title: "List every file in the vault",
});

const VersionSchema = Schema.Struct({
  ...Made,
  commit: Commit,
  erased: Schema.Boolean.annotate({
    description: "Its text was erased for good",
  }),
  now: Schema.Boolean.annotate({ description: "The one it is at now" }),
  path: Schema.String.annotate({ description: "Where it was then" }),
  same: Schema.Boolean.annotate({
    description:
      "It says what the file says now, so bringing it back changes nothing",
  }),
});
export type Version = typeof VersionSchema.Type;

export const pageVersions = defineFunction({
  callers: "app",
  description: "Every version of one file, under all its names, newest first.",
  error: Schema.Union([...VaultFailures, NoteNotFound]),
  id: "markdown-notes::page::versions",
  input: Schema.Struct({ id: Id }),
  output: Schema.Struct({
    checked: Schema.NullOr(Schema.Boolean).annotate({
      description:
        "Whether the person has checked it as it is now; null where that cannot be said: deleted, or not in the knowledge format",
    }),
    deleted: Schema.NullOr(Schema.Struct(Made)),
    path: Schema.String,
    versions: Schema.Array(VersionSchema),
  }),
  readOnly: true,
  title: "List a file's versions",
});

export const pageText = defineFunction({
  callers: "app",
  description: "What a file said in one of its versions.",
  error: Schema.Union([...VaultFailures, NoteNotFound, RevisionNotFound]),
  id: "markdown-notes::page::text",
  input: Schema.Struct({ commit: Commit, id: Id }),
  output: Schema.Struct({
    text: Schema.NullOr(Schema.String).annotate({
      description: "null for what is no text, or too long to show",
    }),
  }),
  readOnly: true,
  title: "Read an old version of a file",
});

export const bringBack = defineFunction({
  callers: "app",
  description:
    "Makes a file what it was in one of its versions, where it is now, or where it was last when it is deleted. It is a new version, so what it says until then stays in the history.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteExists,
    NoteNotFound,
    RevisionNotFound,
  ]),
  id: "markdown-notes::page::bring-back",
  input: takesOnly(Schema.Struct({ commit: Commit, id: Id })),
  onBehalf: "nobody_else",
  output: Written,
  title: "Bring back an old version of a file",
});

export const checkNote = defineFunction({
  callers: "app",
  description:
    "Writes into a note that the person has checked it as it is now. Only for the version they saw: one that came since has to be looked at first.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteNotFound,
    NotInFormat,
    RevisionNotFound,
  ]),
  id: "markdown-notes::page::check",
  input: takesOnly(
    Schema.Struct({
      commit: Commit.annotate({ description: "The version they saw" }),
      id: Id,
    })
  ),
  onBehalf: "nobody_else",
  output: Written,
  title: "Say a note is checked",
});
