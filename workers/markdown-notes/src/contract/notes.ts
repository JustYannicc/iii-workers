// The reads: what a person sees in Obsidian's file list, search, note, backlinks, graph, tags pane and
// daily note. All `readOnly`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  BadPath,
  Commit,
  Day,
  Limit,
  Lines,
  NoteNotFound,
  PathOrName,
  Summary,
  VaultFailures,
} from "./failures.ts";

export const list = defineFunction({
  description:
    "Lists the notes in the vault or one of its folders, most recently changed first.",
  error: Schema.Union([...VaultFailures, BadPath]),
  id: "markdown-notes::list",
  input: Schema.Struct({
    folder: Schema.optionalKey(
      Schema.String.annotate({ description: "Only notes under this folder" })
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
  title: "List notes",
});

export const contents = defineFunction({
  description:
    "What is in the vault or one of its folders, to see where to look before opening notes: each note's title, type and one-sentence description from its header, and the folders below with how many notes each holds.",
  error: Schema.Union([...VaultFailures, BadPath]),
  id: "markdown-notes::contents",
  input: Schema.Struct({
    folder: Schema.optionalKey(
      Schema.String.annotate({
        description: "The folder to look in; the top one when absent",
      })
    ),
    limit: Schema.optionalKey(
      Limit.annotate({
        description: "At most this many notes; 200 when absent",
      })
    ),
  }),
  output: Schema.Struct({
    folders: Schema.Array(
      Schema.Struct({
        notes: Schema.Int.annotate({
          description: "How many notes are in it and below",
        }),
        path: Schema.String,
      })
    ),
    notes: Schema.Array(
      Schema.Struct({
        description: Schema.String.annotate({
          description: "One sentence about it; empty when its header has none",
        }),
        path: Summary.fields.path,
        title: Schema.String.annotate({
          description: "From its header, else the file name",
        }),
        type: Schema.String.annotate({
          description:
            "What kind of note it is, such as Person or Decision; empty when it says none",
        }),
        unchecked: Summary.fields.unchecked,
      })
    ),
    total: Schema.Int.annotate({
      description: "How many notes are in the folder itself, before the limit",
    }),
  }),
  readOnly: true,
  title: "See what is in a folder",
});

export const search = defineFunction({
  description:
    "Finds notes containing every word of a query, in their name or text, case-insensitively, best match first, with the lines that matched. A word starting with # finds the tag.",
  error: Schema.Union([...VaultFailures]),
  id: "markdown-notes::search",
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
  title: "Search notes",
});

export const read = defineFunction({
  description:
    "Reads one note: its text, properties, tags, the notes it links to, and the revision to pass to markdown-notes::edit. Takes a path or a note's name as in a [[link]].",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::read",
  input: Schema.Struct({ path: PathOrName }),
  output: Schema.Struct({
    ...Summary.fields,
    content: Schema.String.annotate({
      description: "The note's Markdown, properties included",
    }),
    links: Schema.Array(Schema.String).annotate({
      description: "Paths of the notes this note links to, each once",
    }),
    properties: Schema.String.annotate({
      description:
        "The note's properties (front matter) as YAML; empty when it has none",
    }),
    revision: Commit.annotate({
      description: "The vault's revision this text is from",
    }),
    tags: Schema.Array(Schema.String).annotate({
      description: "Its tags, from properties and #tags in the text, without #",
    }),
    unresolved: Schema.Array(Schema.String).annotate({
      description: "Links to notes that do not exist, as written",
    }),
  }),
  readOnly: true,
  title: "Read a note",
});

export const backlinks = defineFunction({
  description:
    "Lists the notes that link to a note, with the lines the links are on. Takes a path or a note's name as in a [[link]].",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::backlinks",
  input: Schema.Struct({ path: PathOrName }),
  output: Schema.Struct({
    backlinks: Schema.Array(Schema.Struct({ ...Summary.fields, lines: Lines })),
    path: Schema.String.annotate({
      description: "The note linked to, with .md",
    }),
  }),
  readOnly: true,
  title: "List notes that link here",
});

export const graph = defineFunction({
  description:
    "The graph Obsidian draws: notes and the links between them, of the whole vault or around one note.",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::graph",
  input: Schema.Struct({
    depth: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })).annotate({
        description: "How many links away from the note; 1 when absent",
      })
    ),
    path: Schema.optionalKey(
      PathOrName.annotate({
        description:
          "Only the notes around this one; the whole vault when absent",
      })
    ),
  }),
  output: Schema.Struct({
    links: Schema.Array(
      Schema.Struct({ from: Schema.String, to: Schema.String })
    ),
    notes: Schema.Array(Schema.String).annotate({
      description: "Paths of the notes in the graph",
    }),
  }),
  readOnly: true,
  title: "Show how notes link",
});

export const tags = defineFunction({
  description:
    "Every tag in the vault with how many notes have it, as Obsidian's tags pane shows.",
  error: Schema.Union([...VaultFailures]),
  id: "markdown-notes::tags",
  input: Schema.Struct({}),
  output: Schema.Struct({
    tags: Schema.Array(
      Schema.Struct({
        notes: Schema.Int.annotate({ description: "How many notes have it" }),
        tag: Schema.String.annotate({
          description: "The tag without #, such as project/active",
        }),
      })
    ),
  }),
  readOnly: true,
  title: "List tags",
});

export const readDaily = defineFunction({
  description: "Reads a day's daily note, today's when no date is given.",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::daily::read",
  input: Schema.Struct({
    date: Schema.optionalKey(
      Day.annotate({
        description:
          "The day, as YYYY-MM-DD; today in the timeZone setting when absent",
      })
    ),
  }),
  output: Schema.Struct({
    ...Summary.fields,
    content: Schema.String,
    revision: Commit,
  }),
  readOnly: true,
  title: "Read a day's note",
});
