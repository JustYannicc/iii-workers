// FSRS, the scheduler Anki offers beside SM-2: switching it on or off, and fitting its parameters.
// Anki drops what FSRS remembers of every card with entries in the review log here, and works it out
// again from them. A card with only a part of its reviews here gets another memory than it had, and
// one whose entries FSRS cannot work from, such as only a manual reschedule, gets none; nothing
// brings the old one back. A card with no entries keeps its own. So only a switch that can be taken
// back whole runs.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  exact,
  line,
  own,
  takesOnly,
} from "person-approval/line";

import { AnkiFailure } from "./failures.ts";
import { APPROVED, DeckName, forGood, previewOf } from "./shared.ts";

const SWITCH = "anki::fsrs::switch";
const Enabled = Schema.Struct({
  enabled: Schema.Boolean.annotate({
    description: "true switches FSRS on, false off, for the whole collection",
  }),
});

export const fsrsSet = defineFunction({
  description: `Switches FSRS on for the whole collection, as the switch in Anki's deck options does; schedules stay until cards are next answered. Switching it off, and switching it on where that could not be taken back whole, fail with AsksFirst, changing nothing: ${SWITCH} does those, once the person approved it.`,
  error: AnkiFailure,
  id: "anki::fsrs::set",
  input: takesOnly(Enabled),
  onBehalf: "nobody_else",
  output: Schema.Struct({ fsrs: Schema.Boolean }),
  title: "Enable FSRS",
});

export const fsrsSwitchPreview = defineFunction({
  ...previewOf(SWITCH),
  description: `What ${SWITCH} would do, asked of Anki on a copy of the collection: how many cards' memory it changes (cards), and how many do not get theirs back when it is switched back (cards_lost). It changes nothing; hand both to that function.`,
  input: Enabled,
  output: Schema.Struct({ cards: Schema.Int, cards_lost: Schema.Int }),
  title: "Preview changing the scheduler",
});

const SwitchInput = Schema.Struct({
  ...Enabled.fields,
  cards_lost_now: Schema.Int.annotate({
    description: `cards_lost of ${SWITCH}::preview. The person approving reads it, and nothing changes when it is another number.`,
  }),
  cards_now: Schema.Int.annotate({
    description: `cards of ${SWITCH}::preview. The person approving reads it, and nothing changes when it is another number.`,
  }),
});

const switchLine = ({
  cards_lost_now: lost,
  cards_now,
  enabled,
}: typeof SwitchInput.Type) => {
  const back = own(enabled ? "off" : "on");
  return approvalLine(
    line`Switch FSRS ${own(enabled ? "on" : "off")} for the whole Anki collection. ${enabled ? line`It works out anew what it remembers of ${count(cards_now, "card")}` : line`What it remembers of ${count(cards_now, "card")} is dropped`}. ${lost === 0 ? line`Switching it ${back} again gives every card back what it has now` : line`Switching it ${back} again does not give ${lost} of them back what they have now`}`
  );
};

/** The input of the change, held to the line the person reads. */
export const switching = asked(SwitchInput, switchLine);

export const fsrsSwitch = defineFunction({
  ...forGood(SWITCH),
  description: `Switches FSRS on or off for the whole collection, also where what it remembers of some cards is lost. ${APPROVED}`,
  input: switching.input,
  output: Schema.Struct({ fsrs: Schema.Boolean }),
  title: "Switch FSRS on or off",
});

export const describeFsrsSwitch = describeContract({
  ...fsrsSwitch,
  input: switching.described,
});

const OPTIMIZE = "anki::fsrs::optimize";
const Params = Schema.Array(Schema.Finite);

export const fsrsOptimizePreview = defineFunction({
  ...previewOf(OPTIMIZE),
  description: `The parameters ${OPTIMIZE} would save for a deck's options preset, fitted to the reviews of every deck sharing it, as Anki's Optimize button does. BadInput when there are too few reviews. It changes nothing; hand each field to that function under its name with _now.`,
  input: Schema.Struct({ deck: DeckName }),
  output: Schema.Struct({
    cards: Schema.Int.annotate({
      description: "How many cards FSRS would remember otherwise",
    }),
    decks: Schema.Int.annotate({
      description: "How many decks share the preset",
    }),
    params: Params,
    preset: Schema.String,
    reviews: Schema.Int,
  }),
  title: "Preview FSRS optimization",
});

const OptimizeInput = Schema.Struct({
  cards_now: Schema.Int,
  deck: DeckName,
  decks_now: Schema.Int,
  params_now: Params,
  preset_now: Schema.String,
  reviews_now: Schema.Int,
}).annotate({
  description: `The deck, and each field of ${OPTIMIZE}::preview for it, as it was. Nothing changes when one is another by then.`,
});

const optimizeLine = ({
  cards_now,
  deck,
  decks_now,
  preset_now,
  reviews_now,
}: typeof OptimizeInput.Type) =>
  approvalLine(
    line`Fit FSRS anew to ${count(reviews_now, "review")} for the Anki deck ${exact(deck)}, whose options ${exact(preset_now)} ${count(decks_now, "deck")} ${own(decks_now === 1 ? "uses" : "use")}. It then remembers ${count(cards_now, "card")} otherwise, and the parameters it has now are not kept`
  );

/** The input of the change, held to the line the person reads. */
export const optimizing = asked(OptimizeInput, optimizeLine);

export const fsrsOptimize = defineFunction({
  ...forGood(OPTIMIZE),
  description: `Fits FSRS's parameters to the review history of the decks sharing a deck's options preset, as Anki's Optimize button does, and saves them; the ones before are not kept. ${APPROVED}`,
  input: optimizing.input,
  output: Schema.Struct({ params: Params, preset: Schema.String }),
  title: "Optimize FSRS parameters",
});

export const describeFsrsOptimize = describeContract({
  ...fsrsOptimize,
  input: optimizing.described,
});
