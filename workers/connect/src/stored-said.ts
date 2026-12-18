// How an account record keeps why it needs a person (`reason`) and why its last renewal or check
// failed (`last_error`): each as the sentence connect said, rendered, which an older connect reads
// as it always did, with the phrase it was rendered from beside it (`reason_said`,
// `last_error_said`), which this one reads. An older connect decodes records with Effect's default
// of ignoring keys it does not know, so it keeps the account; one that read a phrase where it
// expects text would drop the whole record, from listings too.
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import { SaidSpec } from "./said-spec.ts";
import type { Saying } from "./said-spec.ts";
import { EARLIER, fitsTable, fromSaying, sayingOf } from "./said.ts";

/** A stored reason or phrase as read: a phrase, or text; anything else reads as empty text. */
type Stored = Saying | string;

const isSaying = Schema.is(SaidSpec);

/**
 * One stored reason or phrase, read leniently: whatever a connect of another version left there
 * decodes, so no reason ever drops its record.
 */
export const StoredReason = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Union([SaidSpec, Schema.String]), {
    decode: SchemaGetter.transform((stored) =>
      isSaying(stored) || Predicate.isString(stored) ? stored : ""
    ),
    encode: SchemaGetter.passthroughSubtype(),
  })
);

/** A stored phrase, when it is one of connect's with arguments that fit it. */
const fitting = (stored: Stored | undefined): Saying | undefined =>
  stored === undefined || Predicate.isString(stored) || !fitsTable(stored)
    ? undefined
    : stored;

/**
 * One reason as read back from its text and the phrase beside it: the phrase, or a phrase stored in
 * the text's place (as connect wrote it before the two were split), when it fits connect's table.
 * Anything else, text above all, is a reason from before and reads as one fixed phrase: stored text
 * is never shown. Nothing when neither is stored.
 */
export const readReason = (
  text: Stored | undefined,
  said: Stored | undefined
): Saying | undefined => {
  if (text === undefined && said === undefined) {
    return undefined;
  }
  return fitting(said) ?? fitting(text) ?? EARLIER;
};

/** One reason as written: the sentence connect says for it, and the phrase that sentence is. */
export const writeReason = (saying: Saying) => {
  const said = fromSaying(saying);
  return { said: sayingOf(said), text: said.text };
};
