// Notes and tags.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { AnkiFailure } from "./failures.ts";
import {
  Bulk,
  DeckName,
  DryRun,
  Note,
  NoteTypeName,
  Paging,
  Query,
  selection,
} from "./shared.ts";

const Fields = Schema.Record(Schema.String, Schema.String).annotate({
  description:
    "Field name to its content (HTML allowed), such as { Front: hola, Back: hello }",
});
const Tags = Schema.Array(Schema.NonEmptyString).annotate({
  description: "Tags; :: makes a hierarchy, such as lang::es",
});

const NewNote = Schema.Struct({
  deck: DeckName,
  fields: Fields,
  note_type: NoteTypeName,
  tags: Schema.optionalKey(Tags),
});

const AllowDuplicate = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Add it even when a note of this type has the same first field; false when absent",
  })
);

export const notesFind = defineFunction({
  description:
    "Finds notes with a search in Anki's own query language, newest first, with their fields, tags, cards and decks.",
  error: AnkiFailure,
  id: "anki::notes::find",
  input: Schema.Struct({ ...Paging, query: Query }),
  output: Schema.Struct({ notes: Schema.Array(Note), total: Schema.Int }),
  readOnly: true,
});

export const notesGet = defineFunction({
  description: "Reads notes by id.",
  error: AnkiFailure,
  id: "anki::notes::get",
  input: Schema.Struct({
    ids: Schema.Array(Schema.Int)
      .check(Schema.isMinLength(1), Schema.isMaxLength(100))
      .annotate({ description: "At most 100" }),
  }),
  output: Schema.Struct({ notes: Schema.Array(Note) }),
  readOnly: true,
});

export const notesAdd = defineFunction({
  description:
    "Adds one note to a deck, which makes its cards. Fails with DuplicateNote when a note of the same type has the same first field, BadInput for an empty first field or a field the note type lacks.",
  error: AnkiFailure,
  id: "anki::notes::add",
  input: Schema.Struct({ ...NewNote.fields, allow_duplicate: AllowDuplicate }),
  onBehalf: "nobody_else",
  output: Note,
});

export const notesAddMany = defineFunction({
  description:
    "Adds many notes at once. The dry run, the default, checks each and says which would be refused and why; with dry_run false the rest are added in one step.",
  error: AnkiFailure,
  id: "anki::notes::add-many",
  input: Schema.Struct({
    allow_duplicate: AllowDuplicate,
    dry_run: DryRun,
    notes: Schema.Array(NewNote).check(Schema.isMinLength(1)),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    added: Schema.Array(Schema.Int),
    dry_run: Schema.Boolean,
    refused: Schema.Array(
      Schema.Struct({
        existing: Schema.optionalKey(Schema.Array(Schema.Int)),
        failure: Schema.String,
        field: Schema.optionalKey(Schema.String),
        index: Schema.Int,
        kind: Schema.optionalKey(Schema.String),
        reason: Schema.optionalKey(Schema.String),
        ref: Schema.optionalKey(Schema.String),
      })
    ),
    would_add: Schema.Int,
  }),
});

export const notesUpdate = defineFunction({
  description:
    "Changes a note's fields and tags. Pass the modified value it was read with as expected_modified, so an edit made meanwhile on another device fails with ChangedSince instead of being overwritten. What it replaces comes back as before; read the note first when the old words matter, since an answer that is lost loses them too.",
  error: AnkiFailure,
  id: "anki::notes::update",
  input: Schema.Struct({
    expected_modified: Schema.optionalKey(Schema.Int),
    fields: Schema.optionalKey(
      Fields.annotate({ description: "Only the fields to change" })
    ),
    id: Schema.Int,
    tags: Schema.optionalKey(
      Tags.annotate({ description: "The note's tags, replacing all" })
    ),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Note.fields,
    before: Schema.Struct({
      fields: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.String).annotate({
          description: "Each field this call changed, with its HTML before",
        })
      ),
      tags: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description: "All the note's tags before, when this call gave tags",
        })
      ),
    }).annotate({
      description:
        "What this call replaced, as it was just before: hand its fields and tags to anki::notes::update to undo it. A card the change made stays, empty: one for a new cloze, or for a field that switches a card on, such as Add Reverse.",
    }),
  }),
});

export const notesDelete = defineFunction({
  description:
    "Deletes notes and their cards, with their review history. The dry run, the default, says how many.",
  error: AnkiFailure,
  id: "anki::notes::delete",
  input: Schema.Struct({ ...selection("notes"), dry_run: DryRun }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ ...Bulk.fields, cards: Schema.Int }),
});

export const notesChangeType = defineFunction({
  description:
    "Moves notes to another note type, fields matched by name. Anki makes this a full-sync change, so while the collection syncs it is refused (WouldForceFullSync): do it in Anki on a computer.",
  error: AnkiFailure,
  id: "anki::notes::change-type",
  input: Schema.Struct({
    ...selection("notes"),
    dry_run: DryRun,
    note_type: NoteTypeName,
  }),
  onBehalf: "nobody_else",
  output: Bulk,
});

export const notesFindReplace = defineFunction({
  description:
    "Anki's Find and Replace over notes' fields. The dry run, the default, makes the change and undoes it, so its count is Anki's own.",
  error: AnkiFailure,
  id: "anki::notes::find-replace",
  input: Schema.Struct({
    ...selection("notes"),
    dry_run: DryRun,
    field: Schema.optionalKey(
      Schema.String.annotate({
        description: "Only this field; all when absent",
      })
    ),
    match_case: Schema.optionalKey(Schema.Boolean),
    regex: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "search is a regular expression" })
    ),
    replacement: Schema.String,
    search: Schema.NonEmptyString,
  }),
  onBehalf: "nobody_else",
  output: Bulk,
});

export const tagsList = defineFunction({
  description:
    "Lists the collection's tags, optionally those starting with a prefix.",
  error: AnkiFailure,
  id: "anki::tags::list",
  input: Schema.Struct({ prefix: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ tags: Schema.Array(Schema.String) }),
  readOnly: true,
});

export const tagsAdd = defineFunction({
  description:
    "Adds tags to notes. The dry run, the default, says how many notes.",
  error: AnkiFailure,
  id: "anki::tags::add",
  input: Schema.Struct({ ...selection("notes"), dry_run: DryRun, tags: Tags }),
  onBehalf: "nobody_else",
  output: Bulk,
});

export const tagsRemove = defineFunction({
  description:
    "Removes tags from notes. The dry run, the default, says how many notes.",
  error: AnkiFailure,
  id: "anki::tags::remove",
  input: Schema.Struct({ ...selection("notes"), dry_run: DryRun, tags: Tags }),
  onBehalf: "nobody_else",
  output: Bulk,
});

export const tagsRename = defineFunction({
  description:
    "Renames a tag and its children (lang::es moves lang::es::verbs too) on every note. The dry run, the default, says how many notes.",
  error: AnkiFailure,
  id: "anki::tags::rename",
  input: Schema.Struct({
    dry_run: DryRun,
    from: Schema.NonEmptyString,
    to: Schema.NonEmptyString,
  }),
  onBehalf: "nobody_else",
  output: Bulk,
});
