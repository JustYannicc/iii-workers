// Media files, and importing and exporting decks and notes.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  exactList,
  line,
  own,
  takesOnly,
} from "person-approval/line";

import { AnkiFailure } from "./failures.ts";
import {
  APPROVED,
  CollectionStatus,
  DeckName,
  DryRun,
  forGood,
  NoteTypeName,
  Paging,
  previewOf,
  Query,
} from "./shared.ts";

const Filename = Schema.NonEmptyString.annotate({
  description: "A file name in the media folder, such as hola.mp3; no folders",
});
const Base64 = Schema.String.annotate({
  description: "The file's bytes, base64",
});

export const mediaAdd = defineFunction({
  description:
    'Adds a media file (image, sound) to the collection; a field refers to it as <img src="name"> or [sound:name]. A different file under a taken name is stored under a new name, which the answer gives.',
  error: AnkiFailure,
  id: "anki::media::add",
  input: takesOnly(Schema.Struct({ data: Base64, filename: Filename })),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    bytes: Schema.Int,
    filename: Schema.String,
    renamed: Schema.Boolean,
  }),
  title: "Add a media file",
});

export const mediaGet = defineFunction({
  description: "Reads a media file's bytes.",
  error: AnkiFailure,
  id: "anki::media::get",
  input: Schema.Struct({ filename: Filename }),
  output: Schema.Struct({
    ...CollectionStatus,
    bytes: Schema.Int,
    data: Base64,
    filename: Schema.String,
  }),
  readOnly: true,
  title: "Read a media file",
});

export const mediaList = defineFunction({
  description:
    "Lists the media folder's files, optionally those matching a pattern such as *.mp3.",
  error: AnkiFailure,
  id: "anki::media::list",
  input: Schema.Struct({
    ...Paging,
    pattern: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    files: Schema.Array(
      Schema.Struct({ bytes: Schema.Int, filename: Schema.String })
    ),
    total: Schema.Int,
  }),
  readOnly: true,
  title: "List media files",
});

const DELETE_MEDIA = "anki::media::delete";
const Filenames = Schema.Array(Filename)
  .check(Schema.isMinLength(1), Schema.isUnique())
  .annotate({
    description:
      "The files, each once; as many as the person can read by their whole names in one line, so delete many in several calls",
  });
const FilesGone = {
  files: Schema.Array(Schema.String),
  still_used: Schema.Array(Schema.String).annotate({
    description: "Those a note still shows or plays",
  }),
};

export const mediaDeletePreview = defineFunction({
  ...previewOf(DELETE_MEDIA),
  description:
    "Which of these media files a note still uses, before anki::media::delete. It changes nothing; hand the number of still_used, and selection, to that function.",
  input: Schema.Struct({ filenames: Filenames }),
  output: Schema.Struct({
    ...FilesGone,
    selection: Schema.String.annotate({
      description:
        "A fingerprint of what is in each file and which of them are used",
    }),
  }),
  title: "Preview deleting media files",
});

const DeleteMediaInput = Schema.Struct({
  filenames: Filenames,
  selection_now: Schema.String.annotate({
    description:
      "selection of anki::media::delete::preview. Nothing is deleted when one of the files is another by then.",
  }),
  still_used_now: Schema.Int.annotate({
    description:
      "How many are in still_used of anki::media::delete::preview. The person approving reads it, and nothing is deleted when it is another number.",
  }),
});

const usedThen = (files: number, used: number) => {
  if (used === 0) {
    return own(files === 1 ? "No note uses it" : "No note uses them");
  }
  return files === 1
    ? own("Notes still use it")
    : line`Notes still use ${used} of them`;
};

const deleteMediaLine = ({
  filenames,
  still_used_now,
}: typeof DeleteMediaInput.Type) =>
  approvalLine(
    line`Delete ${count(filenames.length, "media file")} from Anki on every device: ${exactList(filenames)}. ${usedThen(filenames.length, still_used_now)}`
  );

/** The input of the change, held to the line the person reads. */
export const mediaDeletion = asked(DeleteMediaInput, deleteMediaLine);

export const mediaDelete = defineFunction({
  ...forGood(DELETE_MEDIA),
  description: `Deletes media files on every device after the next sync. They go to the media trash of the Anki that runs here, which this worker cannot bring back from. ${APPROVED}`,
  input: mediaDeletion.input,
  output: Schema.Struct(FilesGone),
  title: "Delete media files",
});

export const describeMediaDelete = describeContract({
  ...mediaDelete,
  input: mediaDeletion.described,
});

export const mediaCheck = defineFunction({
  description:
    "Anki's Check Media: files no note uses, and notes that refer to missing files. Like the menu item it renames files whose names other devices could not store; it deletes nothing.",
  error: AnkiFailure,
  id: "anki::media::check",
  input: takesOnly(Schema.Struct({})),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    missing: Schema.Array(Schema.String),
    missing_count: Schema.Int,
    notes_with_missing: Schema.Array(Schema.Int),
    report: Schema.String,
    unused: Schema.Array(Schema.String),
    unused_count: Schema.Int,
  }),
  title: "Check for missing or unused media",
});

const Format = Schema.Literals(["apkg", "csv"]);

export const exportDeck = defineFunction({
  description:
    "Exports a deck, the notes a search finds, or the whole collection: as an .apkg deck package (with scheduling and media unless told otherwise) or as CSV notes.",
  error: AnkiFailure,
  id: "anki::export",
  input: Schema.Struct({
    deck: Schema.optionalKey(DeckName),
    format: Schema.optionalKey(
      Format.annotate({ description: "apkg when absent" })
    ),
    query: Schema.optionalKey(Query),
    with_media: Schema.optionalKey(Schema.Boolean),
    with_scheduling: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include review history and schedules; true when absent",
      })
    ),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    bytes: Schema.Int,
    data: Base64,
    format: Format,
    notes: Schema.Int,
  }),
  readOnly: true,
  title: "Export a deck or notes",
});

export const importDeck = defineFunction({
  description:
    "Imports an .apkg deck package or a CSV of notes. The dry run, the default, imports into a copy of the collection and reports what Anki would add, update or skip. A .colpkg (a whole collection) is refused: it would overwrite every device.",
  error: AnkiFailure,
  id: "anki::import",
  input: takesOnly(
    Schema.Struct({
      data: Base64,
      deck: Schema.optionalKey(
        DeckName.annotate({ description: "CSV only: the deck its notes go to" })
      ),
      dry_run: DryRun,
      format: Schema.Literals(["apkg", "csv", "colpkg"]),
      note_type: Schema.optionalKey(
        NoteTypeName.annotate({
          description:
            "CSV only: the note type, its columns the note type's fields in order",
        })
      ),
      with_scheduling: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "apkg only: bring the package's review history; false when absent",
        })
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    conflicting: Schema.Int,
    dry_run: Schema.Boolean,
    duplicate: Schema.Int,
    empty_first_field: Schema.Int,
    found: Schema.Int,
    missing_deck: Schema.Int,
    missing_note_type: Schema.Int,
    new: Schema.Int,
    new_note_ids: Schema.Array(Schema.Int),
    updated: Schema.Int,
  }),
  title: "Import a deck or notes",
});
