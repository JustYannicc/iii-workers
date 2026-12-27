// What this worker remembers of 1Password's answers. An answer can arrive minutes after it was
// asked for, so it counts from its question: it is as old as that, and what a later question found
// out stands. A refused token is the exception: it takes back everything.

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

/**
 * The last answer for each store. `unsure`: it only says that 1Password gave none, so a real answer
 * to an earlier question still replaces it.
 */
export const answersKept = <A extends Answered>(
  unsure: (answer: A) => boolean = () => false
) => {
  const kept = new WeakMap<ItemStore, A>();
  const refused = new WeakMap<ItemStore, number>();
  const standsBefore = (known: A, answer: A) =>
    known.question.nth >= answer.question.nth &&
    (unsure(answer) || !unsure(known));
  /** 1Password refused question `nth`: no answer to an earlier one counts any more. */
  const overrule = (store: ItemStore, nth: number) => {
    refused.set(store, Math.max(nth, refused.get(store) ?? 0));
    if ((kept.get(store)?.question.nth ?? nth) < nth) {
      kept.delete(store);
    }
  };
  return {
    get: (store: ItemStore) => kept.get(store),
    forget: (store: ItemStore) => {
      kept.delete(store);
    },
    /** 1Password refused the token: nothing asked until now counts any more. */
    tokenRefused: (store: ItemStore) => {
      overrule(store, asked + 1);
    },
    overrule,
    keep: (store: ItemStore, answer: A) => {
      const known = kept.get(store);
      if (
        answer.question.nth >= (refused.get(store) ?? 0) &&
        (known === undefined || !standsBefore(known, answer))
      ) {
        kept.set(store, answer);
      }
    },
  };
};
