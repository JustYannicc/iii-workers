// What this worker remembers of 1Password's answers. An answer can arrive minutes after it was
// asked for, so it counts from its question: it is as old as that, and what a later question found
// out stands. A refused token is the exception: whenever it is heard, nothing found before counts.

import type { ItemStore } from "./store.ts";

/** One question to 1Password: when it was asked, and which one it was. */
export interface Question {
  readonly at: number;
  readonly nth: number;
}

let asked = 0;

/** A question asked now. */
export const askNow = (): Question => {
  asked += 1;
  return { at: Date.now(), nth: asked };
};

export interface Answered {
  readonly question: Question;
}

/** `found`: it is there. `refused`: 1Password said no. `none`: no answer came. */
export type Says = "found" | "refused" | "none";

/** The last answer for each store. `saysOf` tells what it says. */
export const answersKept = <A extends Answered>(
  saysOf: (answer: A) => Says
) => {
  const kept = new WeakMap<ItemStore, A>();
  const overruled = new WeakMap<ItemStore, number>();
  const counts = (store: ItemStore, answer: A) =>
    saysOf(answer) === "refused" ||
    answer.question.nth >= (overruled.get(store) ?? 0);
  // No answer says nothing against an earlier question's real one.
  const stands = (known: A, answer: A) =>
    known.question.nth >= answer.question.nth &&
    (saysOf(known) !== "none" || saysOf(answer) === "none");
  return {
    get: (store: ItemStore) => kept.get(store),
    forget: (store: ItemStore) => {
      kept.delete(store);
    },
    /**
     * 1Password refused `question`: what was found for an earlier one counts no more, kept or still
     * under way. Without a question, for any asked until now. A refusal that is kept stays.
     */
    overrule: (store: ItemStore, question?: Question) => {
      const nth = question?.nth ?? asked + 1;
      overruled.set(store, Math.max(nth, overruled.get(store) ?? 0));
      const known = kept.get(store);
      if (known !== undefined && !counts(store, known)) {
        kept.delete(store);
      }
    },
    keep: (store: ItemStore, answer: A) => {
      const known = kept.get(store);
      if (
        counts(store, answer) &&
        (known === undefined || !stands(known, answer))
      ) {
        kept.set(store, answer);
      }
    },
  };
};
