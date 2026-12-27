// What this worker remembers of 1Password's answers. An answer can arrive minutes after it was
// asked for, so it counts from its question: it is as old as that, and it never replaces what a
// later question found out.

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

/** The last answer for each store. */
export const answersKept = <A extends Answered>() => {
  const kept = new WeakMap<ItemStore, A>();
  const overruled = new WeakMap<ItemStore, number>();
  /** Answers to `nth` and to the questions before it are not kept from now on. */
  const overrule = (store: ItemStore, nth: number) => {
    overruled.set(store, Math.max(nth, overruled.get(store) ?? 0));
  };
  return {
    get: (store: ItemStore) => kept.get(store),
    forget: (store: ItemStore) => {
      kept.delete(store);
    },
    /** 1Password refused the token: nothing asked until now counts any more. */
    tokenRefused: (store: ItemStore) => {
      kept.delete(store);
      overrule(store, asked);
    },
    overrule,
    keep: (store: ItemStore, answer: A) => {
      const { nth } = answer.question;
      const known = Math.max(
        kept.get(store)?.question.nth ?? 0,
        overruled.get(store) ?? 0
      );
      if (nth > known) {
        kept.set(store, answer);
      }
    },
  };
};
