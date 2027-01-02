/* oxlint-disable max-classes-per-file -- the ways a call fails, a few lines each, imported from one place. */
// Every typed failure of the worker's functions, and the schemas the contracts share.
import * as Schema from "effect/Schema";

export class FolderNotSet extends Schema.TaggedError<FolderNotSet>()(
  "FolderNotSet",
  { setting: Schema.Literal("folder") }
) {
  override get message() {
    return `No vault folder is set: set ${this.setting} in the markdown-notes settings`;
  }
}

export class FolderUnavailable extends Schema.TaggedError<FolderUnavailable>()(
  "FolderUnavailable",
  {
    code: Schema.String,
    landed: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The vault's revision that has the change: it is made, and only the folder on disk is behind. Never send it again; the next call brings the folder along.",
      })
    ),
    path: Schema.optionalKey(
      Schema.String.annotate({ description: "The file in the way, if one is." })
    ),
    setting: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "What in the vault's .git is not the worker's own (code git-settings): git here takes only the worker's own settings, so nothing works until the person removes it.",
      })
    ),
  }
) {
  override get message() {
    const what = this.setting ?? this.path;
    const why = `${this.code}${what === undefined ? "" : `, ${JSON.stringify(what)}`}`;
    return this.landed === undefined
      ? `The vault could not be read or written (${why})`
      : `The change is made (revision ${this.landed}), but the folder on disk could not follow yet (${why}): do not send it again, the next call brings the folder along`;
  }
}

export class BadPath extends Schema.TaggedError<BadPath>()("BadPath", {
  path: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${JSON.stringify(this.path)} is refused: ${this.reason}`;
  }
}

export class NoteNotFound extends Schema.TaggedError<NoteNotFound>()(
  "NoteNotFound",
  { path: Schema.String }
) {
  override get message() {
    return `No note ${JSON.stringify(this.path)}`;
  }
}

export class NoteChanged extends Schema.TaggedError<NoteChanged>()(
  "NoteChanged",
  { path: Schema.String }
) {
  override get message() {
    return `Nothing was erased: ${JSON.stringify(this.path)} is not what the call says, or has changed since. Look again, and ask the person about what is there now`;
  }
}

export class NotInFormat extends Schema.TaggedError<NotInFormat>()(
  "NotInFormat",
  { path: Schema.String }
) {
  override get message() {
    return `${JSON.stringify(this.path)} is refused: notes here are in the Open Knowledge Format, so the text starts with a YAML header between two lines of ---, which says at least the note's type, such as type: Person, each key once. Leave generated and verified out: the worker writes who wrote the note and who checked it`;
  }
}

export class NoteExists extends Schema.TaggedError<NoteExists>()("NoteExists", {
  path: Schema.String,
}) {
  override get message() {
    return `A note ${JSON.stringify(this.path)} already exists`;
  }
}

const ACROSS = {
  in: "a note of the person's stays out of it",
  new: "a new note by an agent goes in it",
  out: "only the person takes a note out of it, once they have checked it",
} as const;

export class AgentsFolder extends Schema.TaggedError<AgentsFolder>()(
  "AgentsFolder",
  {
    folder: Schema.String.annotate({ description: "The agents' folder" }),
    path: Schema.String,
    reason: Schema.Literals(["new", "in", "out"]).annotate({
      description:
        "new: a new note outside the folder; in, out: a move into it or out of it",
    }),
  }
) {
  override get message() {
    return `${JSON.stringify(this.path)} is refused: ${JSON.stringify(this.folder)} is the agents' folder, and ${ACROSS[this.reason]}`;
  }
}

export class RevisionNotFound extends Schema.TaggedError<RevisionNotFound>()(
  "RevisionNotFound",
  { revision: Schema.String }
) {
  override get message() {
    return `No revision ${this.revision} in the vault's history`;
  }
}

export class Conflicted extends Schema.TaggedError<Conflicted>()("Conflicted", {
  conflict: Schema.String,
  paths: Schema.Array(Schema.String),
}) {
  override get message() {
    return `The change conflicts with a newer one and waits as conflict ${this.conflict}`;
  }
}

export class ConflictNotFound extends Schema.TaggedError<ConflictNotFound>()(
  "ConflictNotFound",
  { conflict: Schema.String }
) {
  override get message() {
    return `No conflict ${this.conflict}`;
  }
}

export class ChoicesIncomplete extends Schema.TaggedError<ChoicesIncomplete>()(
  "ChoicesIncomplete",
  {
    missing: Schema.Array(Schema.String).annotate({
      description: "Conflicting paths without a choice",
    }),
    wrong: Schema.Array(
      Schema.Struct({ path: Schema.String, reason: Schema.String })
    ).annotate({ description: "Choices that cannot be taken, each with why" }),
  }
) {
  override get message() {
    return `Say which side to keep for every conflicting path; ${this.missing.length} missing, ${this.wrong.length} that cannot be taken`;
  }
}

export class OperationReused extends Schema.TaggedError<OperationReused>()(
  "OperationReused",
  { operation: Schema.String }
) {
  override get message() {
    return `Operation ${this.operation} was already used for a different change`;
  }
}

export class FileTooLarge extends Schema.TaggedError<FileTooLarge>()(
  "FileTooLarge",
  { path: Schema.String, size: Schema.Int, limit: Schema.Int }
) {
  override get message() {
    return `${JSON.stringify(this.path)} is ${this.size} bytes; the limit is ${this.limit}`;
  }
}

/** The vault cannot be reached: the setting is empty, or the folder or Git failed. */
export const VaultFailures = [FolderNotSet, FolderUnavailable] as const;

export const Commit = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}$/u)
).annotate({
  description: "A commit id of the vault's history, 40 hex characters",
});

export const Path = Schema.String.annotate({
  description:
    "A note's path relative to the vault, with or without .md, such as Projects/Plan.",
});

export const PathOrName = Schema.String.annotate({
  description:
    "A note's path relative to the vault, or its name as in a [[link]], such as Projects/Plan or Plan.",
});

export const Limit = Schema.Int.check(
  Schema.isBetween({ maximum: 1000, minimum: 1 })
);

export const Lines = Schema.Array(
  Schema.Struct({
    line: Schema.Int.annotate({ description: "Line number, from 1" }),
    text: Schema.String.annotate({
      description: "The line, cut to 200 characters",
    }),
  })
);

export const Summary = Schema.Struct({
  modified: Schema.String.annotate({
    description: "Last change, as an ISO 8601 time",
  }),
  path: Schema.String.annotate({
    description: "Path relative to the vault, with .md",
  }),
  size: Schema.Int.annotate({ description: "Size in bytes" }),
  title: Schema.String.annotate({ description: "The file name without .md" }),
  unchecked: Schema.Boolean.annotate({
    description:
      "An agent wrote it and the person has not checked it as it is now: it is in the agents' folder, or, where notes are in the Open Knowledge Format, has no check of theirs since its last change. Never take it for what the person knows or thinks.",
  }),
});

export const Written = Schema.Struct({
  commit: Commit.annotate({
    description: "The vault's revision after the write",
  }),
  created: Schema.Boolean.annotate({
    description: "The note did not exist before this call",
  }),
  path: Schema.String.annotate({
    description: "Path relative to the vault, with .md",
  }),
  size: Schema.Int.annotate({
    description: "Size in bytes after the write; 0 when deleted",
  }),
});

const isDay = (day: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/u.test(day) &&
  new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);

export const Day = Schema.String.check(
  Schema.makeFilter((day: string) => isDay(day) || "a date as YYYY-MM-DD")
);

/** Who changed a note, as the history tells it. */
export const By = Schema.Literals(["device", "agent", "folder"]).annotate({
  description:
    "device: the person, in Obsidian; agent: an agent; folder: it disappeared from the folder on the disk, and nobody can tell who did it",
});
