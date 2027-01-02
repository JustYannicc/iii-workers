// Notes and tags.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  exact,
  exactList,
  joined,
  line,
  nothing,
  own,
  shown,
  takesOnly,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { AnkiFailure } from "./failures.ts";
import {
  APPROVED,
  Bulk,
  Changed,
  CollectionStatus,
  DeckName,
  DryRun,
  forGood,
  Note,
  NoteTypeName,
  Paging,
  Previewed,
  previewOf,
  Query,
  reviewsAfter,
  Seen,
  selection,
  these,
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
  output: Schema.Struct({
    ...CollectionStatus,
    notes: Schema.Array(Note),
    total: Schema.Int,
  }),
  readOnly: true,
  title: "Find notes",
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
  output: Schema.Struct({ ...CollectionStatus, notes: Schema.Array(Note) }),
  readOnly: true,
  title: "Read notes",
});

export const notesAdd = defineFunction({
  description:
    "Adds one note to a deck, which makes its cards. Fails with DuplicateNote when a note of the same type has the same first field, BadInput for an empty first field or a field the note type lacks.",
  error: AnkiFailure,
  id: "anki::notes::add",
  input: takesOnly(
    Schema.Struct({ ...NewNote.fields, allow_duplicate: AllowDuplicate })
  ),
  onBehalf: "nobody_else",
  output: Note,
  title: "Add a note",
});

export const notesAddMany = defineFunction({
  description:
    "Adds many notes at once. The dry run, the default, checks each and says which would be refused and why; with dry_run false the rest are added in one step.",
  error: AnkiFailure,
  id: "anki::notes::add-many",
  input: takesOnly(
    Schema.Struct({
      allow_duplicate: AllowDuplicate,
      dry_run: DryRun,
      notes: Schema.Array(NewNote).check(Schema.isMinLength(1)),
    })
  ),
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
  title: "Add several notes",
});

export const notesUpdate = defineFunction({
  description:
    "Changes a note's fields and tags. Pass the modified value it was read with as expected_modified, so an edit made meanwhile on another device fails with ChangedSince instead of being overwritten. What it replaces comes back as before; read the note first when the old words matter, since an answer that is lost loses them too.",
  error: AnkiFailure,
  id: "anki::notes::update",
  input: takesOnly(
    Schema.Struct({
      expected_modified: Schema.optionalKey(Schema.Int),
      fields: Schema.optionalKey(
        Fields.annotate({ description: "Only the fields to change" })
      ),
      id: Schema.Int,
      tags: Schema.optionalKey(
        Tags.annotate({ description: "The note's tags, replacing all" })
      ),
    })
  ),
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
  title: "Edit a note",
});

const DELETE_NOTES = "anki::notes::delete";

export const notesDeletePreview = defineFunction({
  ...previewOf(DELETE_NOTES),
  description:
    "Which notes anki::notes::delete would delete, and how many cards with them. It changes nothing; hand its seen and cards to that function.",
  input: Schema.Struct(selection("notes")),
  output: Schema.Struct({ ...Previewed, cards: Schema.Int }),
  title: "Preview deleting notes",
});

const DeleteNotesInput = Schema.Struct({
  ...selection("notes"),
  cards_now: Schema.Int.annotate({
    description:
      "cards of anki::notes::delete::preview. The person approving reads it, and nothing is deleted when it is another number.",
  }),
  seen: Seen,
});

const deleteNotesLine = ({ cards_now, seen }: typeof DeleteNotesInput.Type) =>
  approvalLine(
    line`Delete ${count(seen.matched, "Anki note")} for good, with ${count(cards_now, "card")}${these(seen)}${reviewsAfter(cards_now)}`
  );

/** The input of the change, held to the line the person reads. */
export const notesDeletion = asked(DeleteNotesInput, deleteNotesLine);

export const notesDelete = defineFunction({
  ...forGood(DELETE_NOTES),
  description: `Deletes notes and their cards; their reviews stay in the history, but no longer belong to any card. ${APPROVED}`,
  input: notesDeletion.input,
  output: Schema.Struct({ ...Changed, cards: Schema.Int }),
  title: "Delete notes",
});

export const describeNotesDelete = describeContract({
  ...notesDelete,
  input: notesDeletion.described,
});

const CHANGE_TYPE = "anki::notes::change-type";

const Moves = Schema.Array(
  Schema.Struct({ from: Schema.String, to: Schema.String })
);

export const notesChangeTypePreview = defineFunction({
  ...previewOf(CHANGE_TYPE),
  description:
    "What anki::notes::change-type would do to notes of one type: which field goes where, which fields with something in them are lost, and how many cards go, counted by Anki on a copy of the collection. It changes nothing; hand its seen, moves, cards_lost and fields_lost to that function. Refused like it while the collection syncs (WouldForceFullSync).",
  input: Schema.Struct({ ...selection("notes"), note_type: NoteTypeName }),
  output: Schema.Struct({
    ...Previewed,
    cards_lost: Schema.Int,
    fields_lost: Schema.Array(Schema.String),
    moves: Moves.annotate({
      description:
        "Where each field goes: to one of the same name, else to what is left, in order",
    }),
  }),
  title: "Preview a note type change",
});

const ChangeTypeInput = Schema.Struct({
  ...selection("notes"),
  cards_lost_now: Schema.Int.annotate({
    description:
      "cards_lost of anki::notes::change-type::preview. The person approving reads it, and nothing changes when it is another number.",
  }),
  fields_lost_now: Schema.Array(Schema.String).annotate({
    description:
      "fields_lost of anki::notes::change-type::preview. The person approving reads them, and nothing changes when they are others.",
  }),
  moves_now: Moves.annotate({
    description:
      "moves of anki::notes::change-type::preview. The person approving reads which fields get another name, and nothing changes when they are others.",
  }),
  note_type: NoteTypeName,
  seen: Seen,
});

const cardsLost = (cards: number) => {
  if (cards === 0) {
    return line`No card goes`;
  }
  return cards === 1
    ? line`1 of their cards goes, and its reviews no longer belong to any card`
    : line`${cards} of their cards go, and their reviews no longer belong to any card`;
};

/** One takes fifteen characters or more, so a line has no room for more of them by name. */
const MOST_NAMED = 16;

/**
 * The fields that get another name, since they moved by their place: the first `named` of them by
 * name, and how many more.
 */
const renamed = (moves: typeof Moves.Type, named: number): Said => {
  const names = moves
    .slice(0, named)
    .map(({ from, to }) => line`${exact(from)} becomes ${exact(to)}`);
  const left = moves.length - names.length;
  const more = names.length === 0 ? nothing : line` more`;
  const rest =
    left === 1
      ? line`1${more} field changes name`
      : line`${left}${more} fields change name`;
  return line`. ${joined([...names, ...(left === 0 ? [] : [rest])])}`;
};

const changeTypeLine = ({
  cards_lost_now,
  fields_lost_now,
  moves_now,
  note_type,
  seen,
}: typeof ChangeTypeInput.Type) => {
  const moves = moves_now.filter(({ from, to }) => from !== to);
  const saying = (examples: Said, fields: Said) =>
    approvalLine(
      line`Move ${count(seen.matched, "Anki note")} to the note type ${exact(note_type)}${examples}${fields}. ${cardsLost(cards_lost_now)}. ${fields_lost_now.length === 0 ? line`No field is lost` : line`What is in ${exactList(fields_lost_now)} is lost`}`
    );
  // As many fields by name as fit, the preview lists them all. That some change name always stands:
  // what the notes say goes before it.
  const most = Math.min(moves.length, MOST_NAMED);
  const fields =
    moves.length === 0
      ? [nothing]
      : Array.from({ length: most + 1 }, (_, fewer) =>
          renamed(moves, most - fewer)
        );
  const lines = [these(seen), nothing].flatMap((examples) =>
    fields.map((each) => saying(examples, each))
  );
  return (
    lines.find((one) => shown(one) !== undefined) ??
    saying(nothing, fields.at(-1) ?? nothing)
  );
};

/** The input of the change, held to the line the person reads. */
export const typeChange = asked(ChangeTypeInput, changeTypeLine);

export const notesChangeType = defineFunction({
  ...forGood(CHANGE_TYPE),
  description: `Moves notes of one type to another note type. Fields go to those of the same name, then to what is left in order; what has no place is lost, and the cards of templates that have none go, whose reviews no longer belong to any card. Notes of several types are refused (BadInput): move one type at a time. Anki makes this a full-sync change, so while the collection syncs it and its preview are refused (WouldForceFullSync): do it in Anki on a computer. ${APPROVED}`,
  input: typeChange.input,
  output: Schema.Struct(Changed),
  title: "Change the type of notes",
});

export const describeNotesChangeType = describeContract({
  ...notesChangeType,
  input: typeChange.described,
});

const FIND_REPLACE = "anki::notes::find-replace";
const findReplace = {
  ...selection("notes"),
  field: Schema.optionalKey(
    Schema.String.annotate({
      description: "Only this field; all when absent",
    })
  ),
  match_case: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Only where capitals and small letters are the same; false when absent",
    })
  ),
  regex: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "search is a regular expression" })
  ),
  replacement: Schema.String,
  search: Schema.NonEmptyString,
};

export const notesFindReplacePreview = defineFunction({
  ...previewOf(FIND_REPLACE),
  description:
    "How many notes anki::notes::find-replace would change, counted by Anki on a copy of the collection. It changes nothing here; hand its seen and would_change to that function.",
  input: Schema.Struct(findReplace),
  output: Schema.Struct({ ...Previewed, would_change: Schema.Int }),
  title: "Preview find and replace",
});

const FindReplaceInput = Schema.Struct({
  ...findReplace,
  seen: Seen,
  would_change_now: Schema.Int.annotate({
    description:
      "would_change of anki::notes::find-replace::preview. The person approving reads it, and nothing changes when it is another number.",
  }),
});

const findReplaceLine = ({
  field,
  match_case,
  regex,
  replacement,
  search,
  seen,
  would_change_now,
}: typeof FindReplaceInput.Type) =>
  approvalLine(
    line`Replace ${regex === true ? line`what matches ` : nothing}${exact(search)}${match_case === true ? line` in exactly this case` : line` in any case`} with ${exact(replacement)} in ${field === undefined ? line`every field` : line`the field ${exact(field)}`} of ${would_change_now} of ${count(seen.matched, "Anki note")}${these(seen)}. The old text is not kept`
  );

/** The input of the change, held to the line the person reads. */
export const replacing = asked(FindReplaceInput, findReplaceLine);

export const notesFindReplace = defineFunction({
  ...forGood(FIND_REPLACE),
  description: `Anki's Find and Replace over notes' fields; the text it replaces is not kept. Refused when search and replacement are too long for the person to read whole: change such notes with anki::notes::update. ${APPROVED}`,
  input: replacing.input,
  output: Schema.Struct(Changed),
  title: "Find and replace text in notes",
});

export const describeNotesFindReplace = describeContract({
  ...notesFindReplace,
  input: replacing.described,
});

export const tagsList = defineFunction({
  description:
    "Lists the collection's tags, optionally those starting with a prefix.",
  error: AnkiFailure,
  id: "anki::tags::list",
  input: Schema.Struct({ prefix: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    ...CollectionStatus,
    tags: Schema.Array(Schema.String),
  }),
  readOnly: true,
  title: "List tags",
});

export const tagsAdd = defineFunction({
  description:
    "Adds tags to notes. The dry run, the default, says how many notes.",
  error: AnkiFailure,
  id: "anki::tags::add",
  input: takesOnly(
    Schema.Struct({ ...selection("notes"), dry_run: DryRun, tags: Tags })
  ),
  onBehalf: "nobody_else",
  output: Bulk,
  title: "Add tags",
});

const REMOVE_TAGS = "anki::tags::remove";

/** Anki reads a space as the end of a tag, so one with a space in it would be two. */
const TagsOff = Schema.Array(Schema.String.check(Schema.isPattern(/^\S+$/u)))
  .check(Schema.isMinLength(1))
  .annotate({
    description:
      "The tags to take off, none with a space in it. Those below one go along: lang takes lang::es",
  });

export const tagsRemovePreview = defineFunction({
  ...previewOf(REMOVE_TAGS),
  description:
    "Which notes anki::tags::remove would act on, and every tag that would go, those below the ones given included. It changes nothing; hand its seen and tags_going to that function.",
  input: Schema.Struct({ ...selection("notes"), tags: TagsOff }),
  output: Schema.Struct({
    ...Previewed,
    tags_going: Schema.Array(Schema.String),
  }),
  title: "Preview removing tags",
});

const RemoveTagsInput = Schema.Struct({
  ...selection("notes"),
  seen: Seen,
  tags: TagsOff,
  tags_going_now: Schema.Array(Schema.String).annotate({
    description:
      "tags_going of anki::tags::remove::preview. The person approving reads every one, and nothing changes when others would go.",
  }),
});

const removeTagsLine = ({
  seen,
  tags_going_now: going,
}: typeof RemoveTagsInput.Type) =>
  approvalLine(
    going.length === 0
      ? line`Take no tag off ${count(seen.matched, "Anki note")}${these(seen)}: none has one of those`
      : line`Take the ${own(going.length === 1 ? "tag" : "tags")} ${exactList(going)} off ${count(seen.matched, "Anki note")}${these(seen)}. Nothing says afterwards which had ${own(going.length === 1 ? "it" : "them")}`
  );

/** The input of the change, held to the line the person reads. */
export const untagging = asked(RemoveTagsInput, removeTagsLine);

export const tagsRemove = defineFunction({
  ...forGood(REMOVE_TAGS),
  description: `Removes tags and those below them from notes; nothing says afterwards which of them had the tags. Refused when more go than the person can read in one line: take off fewer at once. ${APPROVED}`,
  input: untagging.input,
  output: Schema.Struct(Changed),
  title: "Remove tags",
});

export const describeTagsRemove = describeContract({
  ...tagsRemove,
  input: untagging.described,
});

export const tagsRename = defineFunction({
  description:
    "Renames a tag and its children (lang::es moves lang::es::verbs too) on every note. Refused (BadInput) when notes already have a tag of the new name, since that would merge the two for good. The dry run, the default, says how many notes.",
  error: AnkiFailure,
  id: "anki::tags::rename",
  input: takesOnly(
    Schema.Struct({
      dry_run: DryRun,
      from: Schema.NonEmptyString,
      to: Schema.NonEmptyString,
    })
  ),
  onBehalf: "nobody_else",
  output: Bulk,
  title: "Rename a tag",
});
