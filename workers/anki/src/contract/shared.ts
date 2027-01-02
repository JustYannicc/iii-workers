// Shapes several contracts share: a note, a card, which items a bulk write acts on, and what a
// bulk write or its dry run answers.
import { Schema } from "effect";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { cut, joined, line, nothing } from "person-approval/line";
import type { Said } from "person-approval/line";

import { AnkiFailure } from "./failures.ts";

export const Time = Schema.String.annotate({
  description: "An ISO 8601 time in UTC",
});

export const CollectionStatus = {
  last_sync: Schema.NullOr(Time).annotate({
    description: "When this copy last synced, or null if it never has.",
  }),
  sync_configured: Schema.Boolean.annotate({
    description: "False for a local collection that does not sync.",
  }),
};

export const Limit = Schema.Int.check(
  Schema.isBetween({ maximum: 1000, minimum: 1 })
);
export const Offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Paging = {
  limit: Schema.optionalKey(
    Limit.annotate({ description: "At most this many; 50 when absent" })
  ),
  offset: Schema.optionalKey(
    Offset.annotate({ description: "Skip this many first, to page" })
  ),
};

export const Query = Schema.NonEmptyString.annotate({
  description:
    'A search in Anki\'s own query language, as in its Browse window: deck:Spanish tag:verb is:due, -is:suspended, added:7, prop:ivl>30, "front:*word*"',
});

export const DeckName = Schema.NonEmptyString.annotate({
  description:
    "A deck's full name, subdecks joined with ::, such as Spanish::Verbs",
});

export const NoteTypeName = Schema.NonEmptyString.annotate({
  description: "A note type's name, such as Basic or Cloze",
});

export const DryRun = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Only say what would change; true when absent. Pass false to make the change.",
  })
);

/** Which items a bulk write acts on: ids, or everything a search finds. */
export const selection = (what: "notes" | "cards") => ({
  ids: Schema.optionalKey(
    Schema.Array(Schema.Int).annotate({
      description: `The ${what}' ids. Give ids or query, not both`,
    })
  ),
  query: Schema.optionalKey(
    Query.annotate({
      description: `Every one of the ${what} this search finds, in Anki's query language. Give ids or query, not both`,
    })
  ),
});

export const Bulk = Schema.Struct({
  changed: Schema.optionalKey(
    Schema.Int.annotate({
      description: "How many Anki changed; absent on a dry run",
    })
  ),
  dry_run: Schema.Boolean,
  matched: Schema.Int.annotate({ description: "How many were selected" }),
  sample: Schema.Array(Schema.Int).annotate({
    description: "The first 20 selected ids",
  }),
});

/** What a preview says of the notes or cards it found, which the change takes back unchanged. */
export const Seen = Schema.Struct({
  examples: Schema.Array(Schema.String).annotate({
    description:
      "The start of the first three: the first field that reads as something, else its picture",
  }),
  matched: Schema.Int.annotate({ description: "How many there are" }),
  selection: Schema.String.annotate({
    description: "A fingerprint of exactly these and all their text",
  }),
}).annotate({
  description:
    "seen of the function's ::preview, unchanged. The person approving reads it, and nothing changes when other notes or cards match by then, or one of them says something else.",
});

/** The notes or cards a call acts on, by the start of the first ones. */
export const these = ({ examples, matched }: typeof Seen.Type): Said => {
  const more = matched - examples.length;
  return examples.length === 0
    ? nothing
    : line`: ${joined(examples.map(cut))}${more > 0 ? line` and ${more} more` : nothing}`;
};

/** What becomes of the reviews of cards that go: Anki keeps them in the history, without a card. */
export const reviewsAfter = (cards: number): Said =>
  cards === 0 ? nothing : line`. Their reviews no longer belong to any card`;

export const Previewed = {
  matched: Schema.Int.annotate({ description: "How many were selected" }),
  sample: Schema.Array(Schema.Int).annotate({
    description: "The first 20 selected ids",
  }),
  seen: Seen,
};

export const Changed = {
  changed: Schema.Int.annotate({ description: "How many Anki changed" }),
  matched: Schema.Int.annotate({ description: "How many were selected" }),
  sample: Schema.Array(Schema.Int).annotate({
    description: "The first 20 selected ids",
  }),
};

/**
 * What a change that loses something for good says of itself: it runs only on the person's
 * approval of exactly that call. Anki has no bin, and a backup only comes back as the whole
 * collection, in Anki on a computer.
 */
export const forGood = (id: string) => ({
  approvalDescribe: describeId({ id }),
  error: Schema.Union([AnkiFailure, NeedsPersonApproval]),
  id,
  onBehalf: "deletes_for_good" as const,
});

/** Its preview: what the call would change, changing nothing. */
export const previewOf = (id: string) => ({
  error: AnkiFailure,
  id: `${id}::preview`,
  readOnly: true as const,
});

export const APPROVED =
  "Runs only on the person's approval of exactly this call.";

export const Note = Schema.Struct({
  cards: Schema.Array(Schema.Int),
  decks: Schema.Array(Schema.String),
  fields: Schema.Record(Schema.String, Schema.String).annotate({
    description: "Each field's name and its HTML",
  }),
  id: Schema.Int,
  modified: Schema.Int.annotate({
    description:
      "When it last changed, in seconds; pass it to anki::notes::update as expected_modified",
  }),
  note_type: Schema.String,
  tags: Schema.Array(Schema.String),
});

export const Due = Schema.Struct({
  at: Schema.NullOr(Time).annotate({
    description:
      "When it is due: the time for a learning card, the start of the day for a review card",
  }),
  in_days: Schema.NullOr(Schema.Int).annotate({
    description: "Days from today, negative when overdue; null for new cards",
  }),
  kind: Schema.Literals(["position", "time", "day"]),
  position: Schema.NullOr(Schema.Int).annotate({
    description: "A new card's place in the new-card order",
  }),
});

export const Card = Schema.Struct({
  deck: Schema.String,
  difficulty: Schema.NullOr(Schema.Finite).annotate({
    description: "FSRS difficulty, when FSRS is on",
  }),
  due: Due,
  ease: Schema.NullOr(Schema.Finite).annotate({
    description: "The SM-2 ease factor, such as 2.5",
  }),
  flag: Schema.Int.annotate({
    description:
      "0 none, 1 red, 2 orange, 3 green, 4 blue, 5 pink, 6 turquoise, 7 purple",
  }),
  id: Schema.Int,
  interval_days: Schema.Int,
  lapses: Schema.Int,
  modified: Schema.Int,
  note_id: Schema.Int,
  original_deck: Schema.NullOr(Schema.String).annotate({
    description: "The deck it returns to, while it is in a filtered deck",
  }),
  queue: Schema.String.annotate({
    description:
      "new, learning, review, suspended, buried or preview: what the scheduler does with it now",
  }),
  reviews: Schema.Int,
  stability: Schema.NullOr(Schema.Finite).annotate({
    description: "FSRS stability in days, when FSRS is on",
  }),
  template: Schema.String.annotate({ description: "The card template's name" }),
  type: Schema.String.annotate({
    description: "new, learning, review or relearning",
  }),
});

export const Rendered = {
  answer: Schema.String.annotate({ description: "The answer side as text" }),
  answer_html: Schema.String,
  question: Schema.String.annotate({
    description: "The question side as text",
  }),
  question_html: Schema.String,
};
