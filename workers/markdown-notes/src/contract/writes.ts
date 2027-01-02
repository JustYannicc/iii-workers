// The writes, the history and the conflicts. Every write is a commit in the vault's history, so
// an agent may make it without asking: what a note was before stays there, and markdown-notes::restore
// brings it back. None is `readOnly`, so the rules can still hold one. Each refuses a field it does
// not take, by its name: a misspelt date would be today's note.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  AgentsFolder,
  BadPath,
  ChoicesIncomplete,
  Commit,
  Conflicted,
  ConflictNotFound,
  Day,
  Limit,
  NoteExists,
  NoteNotFound,
  NotInFormat,
  Path,
  RevisionNotFound,
  VaultFailures,
  Written,
} from "./failures.ts";

const Text = Schema.NonEmptyString.annotate({ description: "Markdown to add" });

export const append = defineFunction({
  description:
    "Writes: adds text to the end of an existing note, on a new line. Takes the note's exact path.",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::append",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ path: Path, text: Text })),
  output: Written,
  title: "Add to a note",
});

export const appendDaily = defineFunction({
  description:
    "Writes: adds text to the end of a day's note, today's when no date is given, creating it when it does not exist. With an agents' folder set it is the agents' own note for the day, and the person's stays as it is.",
  error: Schema.Union([...VaultFailures, BadPath]),
  id: "markdown-notes::daily::append",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      date: Schema.optionalKey(
        Day.annotate({
          description:
            "The day, as YYYY-MM-DD; today in the timeZone setting when absent",
        })
      ),
      text: Text,
    })
  ),
  output: Written,
  title: "Add to a day's note",
});

export const create = defineFunction({
  description:
    "Writes: creates a new note, and its folders when they do not exist. With an agents' folder set, only in it (Agents/Trip plan): the person moves it out once they have checked it. Fails when a note of that path exists.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteExists,
    AgentsFolder,
    NotInFormat,
  ]),
  id: "markdown-notes::create",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      content: Schema.String.annotate({ description: "The note's Markdown" }),
      path: Path,
    })
  ),
  output: Written,
  title: "Create a note",
});

export const edit = defineFunction({
  description:
    "Writes: replaces a note's text with new text, as a change to the revision it was read at (from markdown-notes::read). Changes made since then elsewhere in the note are kept; a change to the same lines fails with Conflicted and waits for a person.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteNotFound,
    RevisionNotFound,
    Conflicted,
    NotInFormat,
  ]),
  id: "markdown-notes::edit",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      content: Schema.String.annotate({
        description: "The note's whole new Markdown",
      }),
      path: Path,
      revision: Commit.annotate({
        description: "The revision markdown-notes::read returned with the text",
      }),
    })
  ),
  output: Written,
  title: "Edit a note",
});

export const move = defineFunction({
  description:
    "Writes: renames or moves a note, never into an agents' folder or out of it, where one is set. Links to it are not rewritten. Fails when a note is at the new path.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteNotFound,
    NoteExists,
    AgentsFolder,
  ]),
  id: "markdown-notes::move",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      path: Path,
      to: Path.annotate({ description: "The new path, relative to the vault" }),
    })
  ),
  output: Written,
  title: "Rename or move a note",
});

export const remove = defineFunction({
  description:
    "Writes: deletes a note. Its history keeps it; markdown-notes::restore brings it back.",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::delete",
  keeps:
    "Every version of the note stays in the vault's history, and markdown-notes::restore brings it back.",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ path: Path })),
  output: Written,
  title: "Delete a note",
});

export const restore = defineFunction({
  description:
    "Writes: makes a note what it was at an earlier revision (from markdown-notes::history), as a new change; brings back a deleted note.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteNotFound,
    RevisionNotFound,
  ]),
  id: "markdown-notes::restore",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      path: Path,
      revision: Commit.annotate({
        description: "The revision to take the note from",
      }),
    })
  ),
  output: Written,
  title: "Restore a note",
});

const Entry = Schema.Struct({
  author: Schema.String.annotate({
    description: "Who made it: a device's name, or Agent",
  }),
  commit: Commit,
  message: Schema.String.annotate({
    description: "What it was, such as markdown-notes::append",
  }),
  parents: Schema.Array(Schema.String),
  time: Schema.String.annotate({ description: "When, as an ISO 8601 time" }),
});

export const history = defineFunction({
  description:
    "The vault's history, or one note's, newest first, with who made each change and when. When more is true, pass the last entry's commit as before to read older changes.",
  error: Schema.Union([...VaultFailures, BadPath]),
  id: "markdown-notes::history",
  input: Schema.Struct({
    before: Schema.optionalKey(
      Commit.annotate({
        description: "Only changes older than this one, to page",
      })
    ),
    limit: Schema.optionalKey(
      Limit.annotate({ description: "At most this many; 50 when absent" })
    ),
    path: Schema.optionalKey(
      Path.annotate({ description: "Only changes to this note" })
    ),
  }),
  output: Schema.Struct({
    entries: Schema.Array(Entry),
    more: Schema.Boolean.annotate({
      description:
        "Older changes exist. Pass the last entry's commit as before with the same path.",
    }),
  }),
  readOnly: true,
  title: "Show what changed and when",
});

export const changes = defineFunction({
  description:
    "The notes that differ between two revisions of the vault: each path, and whether it was added, changed or deleted.",
  error: Schema.Union([...VaultFailures, RevisionNotFound]),
  id: "markdown-notes::changes",
  input: Schema.Struct({
    from: Schema.optionalKey(
      Commit.annotate({
        description: "The earlier revision; the start of history when absent",
      })
    ),
    to: Schema.optionalKey(
      Commit.annotate({
        description: "The later revision; the current one when absent",
      })
    ),
  }),
  output: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({
        change: Schema.Literals(["added", "changed", "deleted"]),
        path: Schema.String,
      })
    ),
  }),
  readOnly: true,
  title: "Compare two states of the vault",
});

const ConflictInfo = Schema.Struct({
  author: Schema.String.annotate({
    description: "Whose change could not land",
  }),
  conflict: Schema.String.annotate({
    description: "The conflict's id, for markdown-notes::conflicts::resolve",
  }),
  missing: Schema.Struct({
    vault: Schema.Array(Schema.String),
    write: Schema.Array(Schema.String),
  }).annotate({
    description:
      "Of these notes, the ones a side does not have, since it deleted them or has a folder of that name: choosing that side leaves the note out",
  }),
  paths: Schema.Array(Schema.String).annotate({
    description: "The notes both sides changed",
  }),
  time: Schema.String,
});

export const conflicts = defineFunction({
  description:
    "Changes that could not land because the same lines changed elsewhere first; each waits for a person to choose.",
  error: Schema.Union([...VaultFailures]),
  id: "markdown-notes::conflicts::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ conflicts: Schema.Array(ConflictInfo) }),
  readOnly: true,
  title: "List conflicts",
});

export const resolve = defineFunction({
  callerBound: {
    no: "Only the name shown in the history depends on it: a choice made in Obsidian is written down as that device's, any other as an agent's, and what the gate runs is an agent's.",
  },
  description:
    "Writes: settles a conflict, per note keeping the vault's version, the conflicting change's, or new text. A note whose name is a folder on the other side is kept beside that folder, under the name the answer gives. Both sides stay in history, as the two parents of the settled change, from where markdown-notes::restore brings a note back.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    ConflictNotFound,
    ChoicesIncomplete,
  ]),
  id: "markdown-notes::conflicts::resolve",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      choices: Schema.Array(
        Schema.Struct({
          keep: Schema.Literals(["vault", "write", "text"]).annotate({
            description:
              "vault: the vault's version; write: the conflicting change's; text: the given text",
          }),
          path: Schema.String,
          text: Schema.optionalKey(Schema.String),
        })
      ),
      conflict: Schema.String.check(
        Schema.isPattern(/^[0-9a-f]{12}$/u)
      ).annotate({
        description: "The conflict's id, from markdown-notes::conflicts::list",
      }),
    })
  ),
  output: Schema.Struct({
    commit: Commit,
    paths: Schema.Array(Schema.String).annotate({
      description: "Each settled path, where it is now",
    }),
  }),
  title: "Settle a conflict",
});

export const devices = defineFunction({
  description:
    "The devices that sync the vault: each one's name, when it last synced and to which revision.",
  error: Schema.Union([...VaultFailures]),
  id: "markdown-notes::devices",
  input: Schema.Struct({}),
  output: Schema.Struct({
    devices: Schema.Array(
      Schema.Struct({
        device: Schema.String,
        name: Schema.String,
        revision: Schema.NullOr(Schema.String).annotate({
          description: "The revision it last pulled",
        }),
        seen: Schema.String.annotate({
          description: "When it last called, as an ISO 8601 time",
        }),
      })
    ),
  }),
  readOnly: true,
  title: "List devices that sync",
});
