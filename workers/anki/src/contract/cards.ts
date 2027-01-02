// Cards, studying them, what is due, the review history and statistics, and the due events.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  line,
  nothing,
  own,
  takesOnly,
} from "person-approval/line";

import { AnkiFailure } from "./failures.ts";
import {
  APPROVED,
  Bulk,
  Card,
  Changed,
  CollectionStatus,
  DeckName,
  DryRun,
  forGood,
  Paging,
  Previewed,
  previewOf,
  Query,
  Rendered,
  Seen,
  selection,
  these,
  Time,
} from "./shared.ts";

export const cardsFind = defineFunction({
  description:
    "Finds cards with a search in Anki's own query language (is:due, is:suspended, prop:ivl>30, deck:…), newest first, with their schedule.",
  error: AnkiFailure,
  id: "anki::cards::find",
  input: Schema.Struct({ ...Paging, query: Query }),
  output: Schema.Struct({
    ...CollectionStatus,
    cards: Schema.Array(Card),
    total: Schema.Int,
  }),
  readOnly: true,
  title: "Find cards",
});

export const cardsGet = defineFunction({
  description:
    "Reads cards by id: their schedule, both sides rendered as text and HTML, and Anki's card info (added, first and latest review, time spent, FSRS retrievability).",
  error: AnkiFailure,
  id: "anki::cards::get",
  input: Schema.Struct({
    ids: Schema.Array(Schema.Int)
      .check(Schema.isMinLength(1), Schema.isMaxLength(100))
      .annotate({ description: "At most 100" }),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    cards: Schema.Array(
      Schema.Struct({
        ...Card.fields,
        ...Rendered,
        added: Time,
        first_review: Schema.NullOr(Time),
        latest_review: Schema.NullOr(Time),
        retrievability: Schema.NullOr(Schema.Finite),
        total_seconds: Schema.Finite,
      })
    ),
  }),
  readOnly: true,
  title: "Read cards",
});

const bulkCards = (
  id: string,
  title: string,
  description: string,
  extra: Readonly<Record<string, Schema.Codec<unknown, unknown>>> = {}
) =>
  defineFunction({
    description: `${description} The dry run, the default, says how many cards.`,
    error: AnkiFailure,
    id,
    input: takesOnly(
      Schema.Struct({ ...selection("cards"), dry_run: DryRun, ...extra })
    ),
    onBehalf: "nobody_else",
    output: Bulk,
    title,
  });

export const cardsSuspend = bulkCards(
  "anki::cards::suspend",
  "Suspend cards",
  "Suspends cards: they are not shown until unsuspended."
);
export const cardsUnsuspend = bulkCards(
  "anki::cards::unsuspend",
  "Unsuspend cards",
  "Unsuspends cards."
);
export const cardsBury = bulkCards(
  "anki::cards::bury",
  "Bury cards until tomorrow",
  "Buries cards until the next day."
);
export const cardsUnbury = bulkCards(
  "anki::cards::unbury",
  "Unbury cards",
  "Unburies cards."
);
export const cardsMove = bulkCards(
  "anki::cards::move",
  "Move cards to another deck",
  "Moves cards to another deck.",
  {
    deck: DeckName,
  }
);
export const cardsFlag = bulkCards(
  "anki::cards::flag",
  "Flag cards",
  "Sets a flag on cards: 0 none, 1 red, 2 orange, 3 green, 4 blue, 5 pink, 6 turquoise, 7 purple.",
  { flag: Schema.Int.check(Schema.isBetween({ maximum: 7, minimum: 0 })) }
);
const RESCHEDULE = "anki::cards::reschedule";
const FORGET = "anki::cards::forget";

export const cardsReschedulePreview = defineFunction({
  ...previewOf(RESCHEDULE),
  description:
    "Which cards anki::cards::reschedule would act on. It changes nothing; hand its seen to that function.",
  input: Schema.Struct(selection("cards")),
  output: Schema.Struct(Previewed),
  title: "Preview new due dates",
});

const RescheduleInput = Schema.Struct({
  ...selection("cards"),
  days: Schema.String.check(
    Schema.isPattern(/^\d{1,5}(?:-\d{1,5})?!?$/u)
  ).annotate({ description: "Such as 0, 3, 3-7 or 7!" }),
  seen: Seen,
});

const rescheduleLine = ({ days, seen }: typeof RescheduleInput.Type) => {
  const [first = 0, last = first] = days
    .replace("!", "")
    .split("-")
    .map(Number);
  return approvalLine(
    line`Set ${count(seen.matched, "Anki card")} due in ${first}${last === first ? nothing : line` to ${last}`} days${days.endsWith("!") ? line`, as their interval too` : nothing}${these(seen)}. When each was due is lost`
  );
};

/** The input of the change, held to the line the person reads. */
export const rescheduling = asked(RescheduleInput, rescheduleLine);

export const cardsReschedule = defineFunction({
  ...forGood(RESCHEDULE),
  description: `Sets cards' due date, as Anki's Set Due Date: 0 is today, 3 in three days, 3-7 a random day in that range, and a ! (7!) also makes it the interval. When each was due before is lost. ${APPROVED}`,
  input: rescheduling.input,
  output: Schema.Struct(Changed),
  title: "Reschedule cards",
});

export const describeCardsReschedule = describeContract({
  ...cardsReschedule,
  input: rescheduling.described,
});

export const cardsForgetPreview = defineFunction({
  ...previewOf(FORGET),
  description:
    "Which cards anki::cards::forget would reset. It changes nothing; hand its seen to that function.",
  input: Schema.Struct(selection("cards")),
  output: Schema.Struct(Previewed),
  title: "Preview resetting cards",
});

const ForgetInput = Schema.Struct({
  ...selection("cards"),
  reset_counts: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Also zero reviews and lapses; false when absent",
    })
  ),
  restore_position: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Put them back where they were among new cards; true when absent",
    })
  ),
  seen: Seen,
});

const forgetLine = ({
  reset_counts,
  restore_position,
  seen,
}: typeof ForgetInput.Type) =>
  approvalLine(
    line`Reset ${count(seen.matched, "Anki card")} to new, ${own(restore_position === false ? "after the other new ones" : "in their old place among the new ones")}${these(seen)}. When each was due is lost${reset_counts === true ? line`, and how often each was reviewed and forgotten` : nothing}`
  );

/** The input of the change, held to the line the person reads. */
export const forgetting = asked(ForgetInput, forgetLine);

export const cardsForget = defineFunction({
  ...forGood(FORGET),
  description: `Resets cards to new, as Anki's Forget. Their review history stays; when each was due is lost. ${APPROVED}`,
  input: forgetting.input,
  output: Schema.Struct(Changed),
  title: "Reset cards to new",
});

export const describeCardsForget = describeContract({
  ...cardsForget,
  input: forgetting.described,
});

const Remaining = Schema.Struct({
  learning: Schema.Int,
  new: Schema.Int,
  review: Schema.Int,
});
const Rating = Schema.Literals(["again", "hard", "good", "easy"]);

export const reviewNext = defineFunction({
  description:
    "The next card to study in the deck being studied, as Anki would show it: both sides as text and HTML, what each answer button would schedule (again 1m, good 10m, …) and how many are left. card is null when the deck is done for today. Show the question, then the answer, then call anki::review::answer. It changes nothing: a deck other than the one being studied is refused (BadInput); anki::decks::study chooses it.",
  error: AnkiFailure,
  id: "anki::review::next",
  input: Schema.Struct({
    deck: Schema.optionalKey(
      DeckName.annotate({
        description:
          "The deck expected to be the one being studied; refused when it is another (anki::decks::study chooses it)",
      })
    ),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    buttons: Schema.Array(
      Schema.Struct({ next: Schema.String, rating: Rating })
    ),
    card: Schema.NullOr(Schema.Struct({ ...Card.fields, ...Rendered })),
    deck: Schema.String,
    remaining: Remaining,
  }),
  // It changes nothing; choosing the deck is anki::decks::study, a write.
  readOnly: true,
  title: "Show the next card",
});

export const reviewAnswer = defineFunction({
  description:
    "Answers a card as a person would in Anki (again, hard, good or easy), which schedules it and records the review. It reaches the phone and computer at their next sync.",
  error: AnkiFailure,
  id: "anki::review::answer",
  input: takesOnly(
    Schema.Struct({
      card_id: Schema.Int,
      rating: Rating,
      seconds: Schema.optionalKey(
        Schema.Finite.check(
          Schema.isBetween({ maximum: 3600, minimum: 0 })
        ).annotate({
          description:
            "How long the person took to answer, for Anki's statistics; 0 when absent",
        })
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ card: Card, rating: Rating }),
  title: "Answer a card",
});

export const reviewUndo = defineFunction({
  description:
    "Takes back the last answer given here (anki::review::answer), as Anki's Undo does, until another change to the collection or the next sync (within a minute, with syncAfterWrites); otherwise refused (NotOffered).",
  error: AnkiFailure,
  id: "anki::review::undo",
  input: takesOnly(
    Schema.Struct({
      card_id: Schema.Int.annotate({
        description: "The card that was answered",
      }),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ card: Card }),
  title: "Undo the last answer",
});

const DeckDue = Schema.Struct({
  filtered: Schema.Boolean,
  id: Schema.Int,
  learning: Schema.Int,
  name: Schema.String,
  new: Schema.Int,
  review: Schema.Int,
  total: Schema.Int,
});

export const due = defineFunction({
  description:
    "What is due and when: each deck's new, learning and review cards left today, when the next learning card comes due, when the day ends, and how many reviews fall due each of the coming days.",
  error: AnkiFailure,
  id: "anki::due",
  input: Schema.Struct({
    days: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })).annotate(
        {
          description: "Days of forecast; 7 when absent",
        }
      )
    ),
    deck: Schema.optionalKey(
      DeckName.annotate({ description: "Only this deck and its subdecks" })
    ),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    day_ends_at: Time,
    decks: Schema.Array(DeckDue),
    forecast: Schema.Array(
      Schema.Struct({ date: Time, in_days: Schema.Int, reviews: Schema.Int })
    ),
    next_learning_due: Schema.NullOr(Time),
  }),
  readOnly: true,
  title: "Check cards due",
});

export const reviewsList = defineFunction({
  description:
    "The review history (Anki's revlog), newest first: every answer with its time, rating, kind, interval before and after, and time taken. Filter by card, note, deck or time.",
  error: AnkiFailure,
  id: "anki::reviews::list",
  input: Schema.Struct({
    ...Paging,
    card_id: Schema.optionalKey(Schema.Int),
    deck: Schema.optionalKey(DeckName),
    note_id: Schema.optionalKey(Schema.Int),
    since: Schema.optionalKey(Time),
    until: Schema.optionalKey(Time),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    reviews: Schema.Array(
      Schema.Struct({
        at: Time,
        card_id: Schema.Int,
        deck: Schema.NullOr(Schema.String),
        ease: Schema.NullOr(Schema.Finite),
        interval_days: Schema.Finite.annotate({
          description: "Fractions of a day for learning steps",
        }),
        kind: Schema.String.annotate({
          description:
            "learning, review, relearning, filtered, manual or rescheduled",
        }),
        last_interval_days: Schema.Finite,
        note_id: Schema.NullOr(Schema.Int),
        rating: Schema.NullOr(Rating),
        seconds: Schema.Finite,
      })
    ),
    total: Schema.Int,
  }),
  readOnly: true,
  title: "List past reviews",
});

const Retention = Schema.NullOr(Schema.Finite).annotate({
  description:
    "Share of reviews not answered again, 0 to 1; null without reviews",
});

export const stats = defineFunction({
  description:
    "Statistics as in Anki's Stats window: today's reviews and time, the period's reviews per day and true retention (young and mature), and how many cards are new, learning, young, mature, suspended or buried.",
  error: AnkiFailure,
  id: "anki::stats",
  input: Schema.Struct({
    days: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3650, minimum: 1 })
      ).annotate({
        description: "The period, in days; 30 when absent",
      })
    ),
    deck: Schema.optionalKey(
      DeckName.annotate({ description: "Only this deck and its subdecks" })
    ),
  }),
  output: Schema.Struct({
    ...CollectionStatus,
    cards: Schema.Struct({
      buried: Schema.Int,
      learning: Schema.Int,
      mature: Schema.Int.annotate({
        description: "Interval of 21 days or more",
      }),
      new: Schema.Int,
      suspended: Schema.Int,
      total: Schema.Int,
      young: Schema.Int,
    }),
    days: Schema.Int,
    deck: Schema.NullOr(Schema.String),
    period: Schema.Struct({
      retention: Retention,
      retention_mature: Retention,
      retention_young: Retention,
      reviews: Schema.Int,
      reviews_per_day: Schema.Finite,
      seconds: Schema.Finite,
    }),
    studied_today: Schema.String,
    today: Schema.Struct({
      again: Schema.Int,
      reviews: Schema.Int,
      seconds: Schema.Finite,
    }),
  }),
  readOnly: true,
  title: "Show study statistics",
});

export const DueEvent = Schema.Struct({
  deck: Schema.String,
  deck_id: Schema.Int,
  learning: Schema.Int,
  new: Schema.Int,
  review: Schema.Int,
  total: Schema.Int,
});

export const onDue = defineFunction({
  description:
    "Raised when a deck that had nothing due has cards due: a new day began, a learning step came round, or cards arrived. Parent decks are raised too.",
  id: "anki::on-due",
  input: DueEvent,
  output: DueEvent,
  private: true,
  title: "Cards are due",
});

export const FinishedEvent = Schema.Struct({
  deck: Schema.String,
  deck_id: Schema.Int,
  reviewed_today: Schema.Int,
});

export const onDeckFinished = defineFunction({
  description:
    "Raised when a deck studied today has nothing left due today, wherever it was studied (here, the phone, the computer). Parent decks are raised too.",
  id: "anki::on-deck-finished",
  input: FinishedEvent,
  output: FinishedEvent,
  private: true,
  title: "Deck finished",
});
