/* oxlint-disable max-classes-per-file -- the five ways a call fails, a few lines each, imported from one place. */
// What the worker offers: ids, typed input and output, typed failures. A worker that calls these
// imports this file (`import { read } from "obsidian/contracts"`).
//
// Reads are `readOnly`. The three writes (append, daily::append, create) leave it out, so MCP hosts
// ask before running them and iii-permissions.yaml leaves them to approval.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

export class FolderNotSet extends Schema.TaggedError<FolderNotSet>()(
  "FolderNotSet",
  { setting: Schema.Literal("folder") }
) {
  override get message() {
    return `No notes folder is set: set ${this.setting} in the obsidian settings`;
  }
}

export class FolderUnavailable extends Schema.TaggedError<FolderUnavailable>()(
  "FolderUnavailable",
  { code: Schema.String }
) {
  override get message() {
    return `The notes folder could not be read or written (${this.code})`;
  }
}

export class BadPath extends Schema.TaggedError<BadPath>()("BadPath", {
  path: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${JSON.stringify(this.path)} is not a note path: ${this.reason}`;
  }
}

export class NoteNotFound extends Schema.TaggedError<NoteNotFound>()(
  "NoteNotFound",
  {
    path: Schema.String,
  }
) {
  override get message() {
    return `No note ${JSON.stringify(this.path)}`;
  }
}

export class NoteExists extends Schema.TaggedError<NoteExists>()("NoteExists", {
  path: Schema.String,
}) {
  override get message() {
    return `A note ${JSON.stringify(this.path)} already exists`;
  }
}

const Path = Schema.String.annotate({
  description:
    "A note's path relative to the notes folder, with or without .md, such as Projects/Plan.",
});
const PathOrName = Schema.String.annotate({
  description:
    "A note's path relative to the notes folder, or its name as in a [[link]], such as Projects/Plan or Plan.",
});
const Limit = Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 }));
const Lines = Schema.Array(
  Schema.Struct({
    line: Schema.Int.annotate({ description: "Line number, from 1" }),
    text: Schema.String.annotate({
      description: "The line, cut to 200 characters",
    }),
  })
);

const Summary = Schema.Struct({
  modified: Schema.String.annotate({
    description: "Last change, as an ISO 8601 time",
  }),
  path: Schema.String.annotate({
    description: "Path relative to the notes folder, with .md",
  }),
  size: Schema.Int.annotate({ description: "Size in bytes" }),
  title: Schema.String.annotate({ description: "The file name without .md" }),
});
const Written = Schema.Struct({
  created: Schema.Boolean.annotate({
    description: "The note did not exist before this call",
  }),
  path: Schema.String.annotate({
    description: "Path relative to the notes folder, with .md",
  }),
  size: Schema.Int.annotate({ description: "Size in bytes after the write" }),
});

const Folder = Schema.Union([FolderNotSet, FolderUnavailable]);

export const list = defineFunction({
  description:
    "Lists the notes in the notes folder or one of its folders, most recently changed first.",
  error: Schema.Union([FolderNotSet, FolderUnavailable, BadPath]),
  id: "obsidian::list",
  input: Schema.Struct({
    folder: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only notes under this folder, relative to the notes folder",
      })
    ),
    limit: Schema.optionalKey(
      Limit.annotate({ description: "At most this many; 100 when absent" })
    ),
  }),
  output: Schema.Struct({
    notes: Schema.Array(Summary),
    total: Schema.Int.annotate({
      description: "How many notes there are, before the limit",
    }),
  }),
  readOnly: true,
});

export const search = defineFunction({
  description:
    "Finds notes containing every word of a query, in their name or text, case-insensitively, best match first, with the lines that matched.",
  error: Folder,
  id: "obsidian::search",
  input: Schema.Struct({
    limit: Schema.optionalKey(
      Limit.annotate({
        description:
          "At most this many notes; the searchLimit setting when absent",
      })
    ),
    query: Schema.NonEmptyString.annotate({
      description: "Words to find, such as quarterly plan",
    }),
  }),
  output: Schema.Struct({
    matches: Schema.Array(Schema.Struct({ ...Summary.fields, lines: Lines })),
    total: Schema.Int.annotate({
      description: "How many notes matched, before the limit",
    }),
  }),
  readOnly: true,
});

export const read = defineFunction({
  description:
    "Reads one note: its text, when it changed, and the notes it links to. Takes a path or a note's name as in a [[link]].",
  error: Schema.Union([FolderNotSet, FolderUnavailable, BadPath, NoteNotFound]),
  id: "obsidian::read",
  input: Schema.Struct({ path: PathOrName }),
  output: Schema.Struct({
    ...Summary.fields,
    content: Schema.String.annotate({
      description: "The note's Markdown, front matter included",
    }),
    links: Schema.Array(Schema.String).annotate({
      description: "Paths of the notes this note links to, each once",
    }),
    unresolved: Schema.Array(Schema.String).annotate({
      description: "Links to notes that do not exist, as written",
    }),
  }),
  readOnly: true,
});

export const backlinks = defineFunction({
  description:
    "Lists the notes that link to a note, with the lines the links are on. Takes a path or a note's name as in a [[link]].",
  error: Schema.Union([FolderNotSet, FolderUnavailable, BadPath, NoteNotFound]),
  id: "obsidian::backlinks",
  input: Schema.Struct({ path: PathOrName }),
  output: Schema.Struct({
    backlinks: Schema.Array(Schema.Struct({ ...Summary.fields, lines: Lines })),
    path: Schema.String.annotate({
      description: "The note linked to, with .md",
    }),
  }),
  readOnly: true,
});

const isDay = (day: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/u.test(day) &&
  new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);

const Text = Schema.NonEmptyString.annotate({ description: "Markdown to add" });

export const append = defineFunction({
  description:
    "Writes: adds text to the end of an existing note, on a new line. Takes the note's exact path.",
  error: Schema.Union([FolderNotSet, FolderUnavailable, BadPath, NoteNotFound]),
  id: "obsidian::append",
  input: Schema.Struct({ path: Path, text: Text }),
  output: Written,
});

export const appendDaily = defineFunction({
  description:
    "Writes: adds text to the end of a day's daily note, today's when no date is given, creating the note when it does not exist.",
  error: Schema.Union([FolderNotSet, FolderUnavailable, BadPath]),
  id: "obsidian::daily::append",
  input: Schema.Struct({
    date: Schema.optionalKey(
      Schema.String.check(
        Schema.makeFilter((day: string) => isDay(day) || "a date as YYYY-MM-DD")
      ).annotate({
        description:
          "The day, as YYYY-MM-DD; today in the timeZone setting when absent",
      })
    ),
    text: Text,
  }),
  output: Written,
});

export const create = defineFunction({
  description:
    "Writes: creates a new note, and its folders when they do not exist. Fails when a note of that path exists.",
  error: Schema.Union([FolderNotSet, FolderUnavailable, BadPath, NoteExists]),
  id: "obsidian::create",
  input: Schema.Struct({
    content: Schema.String.annotate({ description: "The note's Markdown" }),
    path: Path,
  }),
  output: Written,
});
