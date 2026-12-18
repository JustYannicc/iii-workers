// What the page says when something it asked of connect did not go through: only connect's own
// words, never the text a failure arrived with. A failure connect built carries the phrase it said
// (`said`) beside the sentence rendered from it (`reason`), and only then is that sentence shown.
// connect's few failures without a phrase get the page's own fixed sentence, and anything else (a
// call that failed in the console's client, an engine's refusal, a failure of an unknown tag)
// one generic sentence: their text can echo what the call carried, a pasted key included.
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { SaidSpec } from "../../src/said-spec.ts";

/** A sentence the page itself says, as a failure: shown as it is. */
export class SaidHere extends Data.TaggedError("SaidHere")<{
  readonly message: string;
}> {}

/** What any failure that is none of connect's, or carries no words of its own, is said as. */
export const GENERIC =
  "It did not go through, for a reason connect cannot repeat here. Try again.";

/** connect's failures that carry no phrase, each said in the page's own words. */
const WITHOUT_PHRASE = new Map<string, string>([
  [
    "AccountNotFound",
    "That account is not connected any more. Reload the page to see the accounts there are.",
  ],
  ["NameTaken", "Another account of this sign-in already has that name."],
  [
    "UnknownService",
    "That service is not registered any more. Reload the page to see what can be connected.",
  ],
]);

const isConnects = Schema.is(
  Schema.Struct({ reason: Schema.String, said: SaidSpec })
);

/** A failure as a call answers it: one of connect's, the console's CallFailed, or the page's own. */
export interface Failure {
  readonly _tag: string;
}

/** A failure, in words the page may show: connect's own, the page's own, or the generic one. */
export const wordsFor = (failure: Failure): string => {
  if (failure instanceof SaidHere) {
    return failure.message;
  }
  if (isConnects(failure)) {
    return failure.reason;
  }
  return WITHOUT_PHRASE.get(failure._tag) ?? GENERIC;
};

/** Why a call or a read failed, in words the page may show; a defect is said generically. */
export const causeWords = <E extends Failure>(cause: Cause.Cause<E>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => GENERIC,
    onSome: wordsFor,
  });
