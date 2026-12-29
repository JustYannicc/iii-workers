// What runs only once a person allowed exactly that, on `person-approval`'s quotes.
// smart-home::actions::ask keeps a quote of one call: what the person reads (its words) is shown, and
// the call itself (the action, its target and data) is kept, in this worker's state scope,
// signed by this worker. smart-home::actions::call-sensitive takes the quote and those words as its
// input, so the approval a person sees in iii's approval-gate shows exactly them, and spends it:
// the gate's receipt for a person's allow of exactly that call first, then the quote, offered to
// that function, unused, unexpired and showing the same words, used up once.
import { Effect, Schema } from "effect";
import { QuoteRefused, quotes } from "person-approval";
import type { Offer } from "person-approval";

import { ActionId, BackendId, Target } from "./contracts/shapes.ts";
import type { Judged } from "./sensitive.ts";
import { settings } from "./settings.ts";

const SCOPE = "home";

export const store = quotes({
  minutes: settings.get.pipe(Effect.map(({ quoteMinutes }) => quoteMinutes)),
  scope: SCOPE,
});

/** A call as a quote keeps it: exactly what will run. */
export const QuotedCall = Schema.Struct({
  action: ActionId,
  backend: Schema.optionalKey(BackendId),
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  response: Schema.optionalKey(Schema.Boolean),
  target: Schema.optionalKey(Target),
});

const QuotedCallJson = Schema.fromJsonString(QuotedCall);
const encodeCall = Schema.encodeSync(QuotedCallJson);
const decodeCall = Schema.decodeUnknownEffect(QuotedCallJson);

/** Nothing here is money: every quote is for a total of 0. */
export const TOTAL = 0;

/** What a call reaches, to compare: each entity once, and whether it does what its author wrote. */
const reachText = (reached: readonly Judged[]) =>
  JSON.stringify(
    [
      ...new Set(reached.map(({ id, opaque }) => `${id}${opaque ? " *" : ""}`)),
    ].toSorted((a, b) => Number(a > b) - Number(a < b))
  );

/** Keep a quote of one call for `spec`; its id and expiry go back, with the words shown. */
export const offerCall = (
  spec: { readonly id: string },
  asked: typeof QuotedCall.Type,
  words: string,
  reached: readonly Judged[]
) =>
  store
    .offer({
      kept: { call: encodeCall(asked), reaches: reachText(reached) },
      shown: { words },
      spec,
      total: TOTAL,
    })
    .pipe(Effect.map(({ expires, quote }) => ({ expires, quote, words })));

/** The call a spent quote kept. This worker signed it, so one it cannot read is a defect. */
export const keptCall = (kept: Readonly<Record<string, string>>) =>
  decodeCall(kept.call).pipe(Effect.orDie);

/**
 * Refuses a spent quote whose call reaches something else now: a scene or a group is looked up
 * when it runs, so one that changed since the question is not what the person allowed.
 */
export const refuseOtherReach = (
  { kept, quote }: Pick<Offer, "kept" | "quote">,
  reached: readonly Judged[]
) =>
  kept.reaches === reachText(reached)
    ? Effect.void
    : Effect.fail(
        new QuoteRefused({
          changed: ["reaches"],
          message: `What quote ${quote} reaches has changed since it was asked, such as what a scene or a group holds; nothing was done. Ask again.`,
          quote,
          reason: "changed",
        })
      );
