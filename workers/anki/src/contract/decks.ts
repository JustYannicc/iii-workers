// Decks, their option presets, filtered decks, and note types.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { AnkiFailure } from "./failures.ts";
import { DeckName, DryRun, NoteTypeName, Query } from "./shared.ts";

const Deck = Schema.Struct({
  cards: Schema.Int,
  filtered: Schema.Boolean,
  id: Schema.Int,
  learning: Schema.Int.annotate({ description: "Learning cards due now" }),
  name: Schema.String,
  new: Schema.Int.annotate({
    description: "New cards left today, within the daily limit",
  }),
  review: Schema.Int.annotate({
    description: "Reviews due today, within the daily limit",
  }),
});

export const decksList = defineFunction({
  description:
    "Lists every deck with its full name, its card count, and what is due in it today, as on Anki's deck screen.",
  error: AnkiFailure,
  id: "anki::decks::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ decks: Schema.Array(Deck) }),
  readOnly: true,
});

export const decksCreate = defineFunction({
  description:
    "Creates a deck, and the parents its name implies (Spanish::Verbs makes Spanish too). An existing deck is returned with created false.",
  error: AnkiFailure,
  id: "anki::decks::create",
  input: Schema.Struct({ name: DeckName }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    created: Schema.Boolean,
    id: Schema.Int,
    name: Schema.String,
  }),
});

export const decksCreateFiltered = defineFunction({
  description:
    "Creates a filtered deck (Anki's custom study) from a search and fills it. Deleting it with anki::decks::delete returns its cards to their decks.",
  error: AnkiFailure,
  id: "anki::decks::create-filtered",
  input: Schema.Struct({
    limit: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 99_999, minimum: 1 })
      ).annotate({
        description: "At most this many cards; 100 when absent",
      })
    ),
    name: DeckName,
    order: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "Anki's order: 0 oldest seen first, 1 random, 2 increasing intervals, 3 decreasing intervals, 4 most lapses, 5 order added, 6 order due, 7 latest added first, 8 relative overdueness",
      })
    ),
    reschedule: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Answers change the cards' schedules; true when absent",
      })
    ),
    search: Query,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    cards: Schema.Int,
    id: Schema.Int,
    name: Schema.String,
  }),
});

export const decksStudy = defineFunction({
  description:
    "Chooses the deck to study, as clicking it in Anki does: anki::review::next then shows its cards. It is saved in the collection, so it follows the write rules (NotSyncedYet, FullSyncRequired) and reaches the devices at their next sync.",
  error: AnkiFailure,
  id: "anki::decks::study",
  input: Schema.Struct({ deck: DeckName }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ deck: Schema.String, id: Schema.Int }),
});

export const decksRename = defineFunction({
  description: "Renames a deck, or moves it under another with a :: name.",
  error: AnkiFailure,
  id: "anki::decks::rename",
  input: Schema.Struct({ deck: DeckName, name: DeckName }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: Schema.Int, name: Schema.String }),
});

export const decksDelete = defineFunction({
  description:
    "Deletes a deck with its subdecks and every card in them (a filtered deck only returns its cards). The dry run, the default, says how many cards would go.",
  error: AnkiFailure,
  id: "anki::decks::delete",
  input: Schema.Struct({ deck: DeckName, dry_run: DryRun }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    cards: Schema.Int,
    deck: Schema.String,
    dry_run: Schema.Boolean,
    subdecks: Schema.Array(Schema.String),
  }),
});

const Steps = Schema.Array(Schema.Finite).annotate({
  description: "Steps in minutes",
});

const OptionFields = {
  bury_interday_learning: Schema.Boolean,
  bury_new: Schema.Boolean.annotate({
    description: "Bury new siblings until the next day",
  }),
  bury_reviews: Schema.Boolean,
  desired_retention: Schema.Finite.annotate({
    description: "FSRS's target, such as 0.9",
  }),
  easy_interval: Schema.Int.annotate({ description: "Days" }),
  graduating_interval: Schema.Int.annotate({ description: "Days" }),
  leech_action: Schema.Literals(["suspend", "tag"]),
  leech_threshold: Schema.Int,
  learning_steps: Steps,
  maximum_interval: Schema.Int.annotate({ description: "Days" }),
  new_per_day: Schema.Int,
  relearning_steps: Steps,
  reviews_per_day: Schema.Int,
  starting_ease: Schema.Finite.annotate({ description: "SM-2, such as 2.5" }),
};

const Options = Schema.Struct({
  fsrs: Schema.Boolean.annotate({
    description:
      "Whether FSRS schedules the collection (changed in Anki's deck options)",
  }),
  options: Schema.Struct(OptionFields),
  preset: Schema.String,
  preset_id: Schema.Int,
  shared_with: Schema.Array(Schema.String).annotate({
    description: "Every deck using this preset: a change reaches all of them",
  }),
});

export const optionsGet = defineFunction({
  description:
    "Reads the options preset a deck uses: daily limits, learning steps, intervals, burying, leeches, and which decks share the preset.",
  error: AnkiFailure,
  id: "anki::decks::options::get",
  input: Schema.Struct({ deck: DeckName }),
  output: Options,
  readOnly: true,
});

/** Any of the options, for a change of some and for what it replaced. */
const SomeOptions = Schema.Struct({
  bury_interday_learning: Schema.optionalKey(
    OptionFields.bury_interday_learning
  ),
  bury_new: Schema.optionalKey(OptionFields.bury_new),
  bury_reviews: Schema.optionalKey(OptionFields.bury_reviews),
  desired_retention: Schema.optionalKey(OptionFields.desired_retention),
  easy_interval: Schema.optionalKey(OptionFields.easy_interval),
  graduating_interval: Schema.optionalKey(OptionFields.graduating_interval),
  leech_action: Schema.optionalKey(OptionFields.leech_action),
  leech_threshold: Schema.optionalKey(OptionFields.leech_threshold),
  learning_steps: Schema.optionalKey(OptionFields.learning_steps),
  maximum_interval: Schema.optionalKey(OptionFields.maximum_interval),
  new_per_day: Schema.optionalKey(OptionFields.new_per_day),
  relearning_steps: Schema.optionalKey(OptionFields.relearning_steps),
  reviews_per_day: Schema.optionalKey(OptionFields.reviews_per_day),
  starting_ease: Schema.optionalKey(OptionFields.starting_ease),
});

export const optionsSet = defineFunction({
  description:
    "Changes options of the preset a deck uses; every deck sharing the preset gets the change (anki::decks::options::get lists them). What it replaces comes back as before.",
  error: AnkiFailure,
  id: "anki::decks::options::set",
  input: Schema.Struct({
    deck: DeckName,
    options: SomeOptions.annotate({
      description: "Only the options to change",
    }),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Options.fields,
    before: SomeOptions.annotate({
      description:
        "The options this call changed, as they were just before: hand them back as options to undo it.",
    }),
  }),
});

export const fsrsSet = defineFunction({
  description:
    "Switches FSRS on or off for the whole collection, as the FSRS switch in Anki's deck options does. Existing schedules stay until cards are next answered. Switching it off drops what FSRS knows (stability, difficulty) of every card with entries in the review log here, and switching it on works that out again from them. A card whose entries FSRS cannot work from, such as only a manual reschedule, loses it for good; one with only a part of its reviews here gets other values than it had. A card with no entries keeps its values.",
  error: AnkiFailure,
  id: "anki::fsrs::set",
  input: Schema.Struct({ enabled: Schema.Boolean }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ fsrs: Schema.Boolean }),
});

export const fsrsOptimize = defineFunction({
  description:
    "Fits FSRS's parameters to the review history of the decks sharing a deck's options preset, as Anki's Optimize button does. The dry run, the default, gives the parameters without saving them.",
  error: AnkiFailure,
  id: "anki::fsrs::optimize",
  input: Schema.Struct({ deck: DeckName, dry_run: DryRun }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    dry_run: Schema.Boolean,
    params: Schema.Array(Schema.Finite),
    preset: Schema.String,
    reviews_used: Schema.Int,
  }),
});

const NoteTypeSummary = {
  cloze: Schema.Boolean,
  fields: Schema.Array(Schema.String),
  id: Schema.Int,
  name: Schema.String,
  notes: Schema.Int,
  templates: Schema.Array(Schema.String).annotate({
    description: "Card templates, one card each",
  }),
};

const Template = Schema.Struct({
  back: Schema.String.annotate({
    description:
      "The answer side's template, such as {{FrontSide}}<hr id=answer>{{Back}}",
  }),
  front: Schema.String.annotate({
    description: "The question side's template, such as {{Front}}",
  }),
  name: Schema.NonEmptyString,
});

const NoteTypeDetail = Schema.Struct({
  ...NoteTypeSummary,
  css: Schema.String,
  field_details: Schema.Array(
    Schema.Struct({
      font: Schema.String,
      name: Schema.String,
      rtl: Schema.Boolean,
      size: Schema.Int,
    })
  ),
  sort_field: Schema.NullOr(Schema.String),
  template_details: Schema.Array(Template),
});

export const noteTypesList = defineFunction({
  description:
    "Lists the note types with their fields, card templates and how many notes use each.",
  error: AnkiFailure,
  id: "anki::note-types::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    note_types: Schema.Array(Schema.Struct(NoteTypeSummary)),
  }),
  readOnly: true,
});

export const noteTypesGet = defineFunction({
  description:
    "Reads one note type in full: fields, card templates (front and back) and styling.",
  error: AnkiFailure,
  id: "anki::note-types::get",
  input: Schema.Struct({ note_type: NoteTypeName }),
  output: NoteTypeDetail,
  readOnly: true,
});

export const noteTypesCreate = defineFunction({
  description:
    "Creates a note type from one of Anki's own kinds or as a copy of another, optionally with its own fields, templates and styling. A new note type syncs normally.",
  error: AnkiFailure,
  id: "anki::note-types::create",
  input: Schema.Struct({
    copy_of: Schema.optionalKey(NoteTypeName),
    css: Schema.optionalKey(Schema.String),
    fields: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    kind: Schema.optionalKey(
      Schema.Literals([
        "basic",
        "basic-reversed",
        "basic-optional-reversed",
        "basic-typing",
        "cloze",
        "image-occlusion",
      ]).annotate({
        description:
          "Which of Anki's note types to start from; basic when absent",
      })
    ),
    name: NoteTypeName,
    templates: Schema.optionalKey(Schema.Array(Template)),
  }),
  onBehalf: "nobody_else",
  output: NoteTypeDetail,
});

export const noteTypesEdit = defineFunction({
  description:
    "Changes a note type: its name, styling, the text of its card templates, field names. Adding a field or a card template forces a full sync in Anki, so it is undone and refused (WouldForceFullSync) while the collection syncs: do that in Anki on a computer.",
  error: AnkiFailure,
  id: "anki::note-types::edit",
  input: Schema.Struct({
    add_fields: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    add_templates: Schema.optionalKey(Schema.Array(Template)),
    css: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(
      NoteTypeName.annotate({ description: "A new name" })
    ),
    note_type: NoteTypeName,
    rename_fields: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          from: Schema.NonEmptyString,
          to: Schema.NonEmptyString,
        })
      )
    ),
    templates: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          back: Schema.optionalKey(Schema.String),
          front: Schema.optionalKey(Schema.String),
          name: Schema.NonEmptyString.annotate({
            description: "The template to change",
          }),
        })
      )
    ),
  }),
  onBehalf: "nobody_else",
  output: NoteTypeDetail,
});

export const noteTypesDelete = defineFunction({
  description:
    "Deletes a note type and all its notes. It forces a full sync in Anki, so while the collection syncs it is refused (WouldForceFullSync); the dry run says how many notes it holds.",
  error: AnkiFailure,
  id: "anki::note-types::delete",
  input: Schema.Struct({ dry_run: DryRun, note_type: NoteTypeName }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    dry_run: Schema.Boolean,
    note_type: Schema.String,
    notes: Schema.Int,
  }),
});
