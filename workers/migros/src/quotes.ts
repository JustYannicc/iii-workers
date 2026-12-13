// What spends money, and only once a person allowed exactly that. A function that spends (placing
// an order, changing one, moving it to a slot with another fee) first offers a quote: what will
// happen and for how much. The spending function takes that quote as its input, so the approval a
// person sees in iii's approval-gate shows exactly it.
//
// Both halves are `person-approval`'s: the gate's receipt for a person's allow of exactly this
// call, spent once (`NeedsPersonApproval` otherwise, with its reason), then the quote, signed by
// this worker, offered to this function and account, unused, unexpired and unchanged, used up with
// a compare-and-set. Here they keep this worker's own failures: `QuoteGone` and `Changed`. The spending
// functions refuse until their routes are confirmed against the shop (src/functions.ts); this is
// what they spend with once served.
import { Effect } from "effect";
import { quotes } from "person-approval";
import type { ApprovalSpec, QuoteRefused } from "person-approval";

import { Changed, QuoteGone } from "./contracts.ts";
import { settings } from "./settings.ts";
import { SCOPE } from "./store.ts";

type Part = Changed["what"][number];

const store = quotes({
  minutes: settings.get.pipe(Effect.map(({ quoteMinutes }) => quoteMinutes)),
  scope: SCOPE,
});

/** Keep a new quote; its id and expiry go back to the caller. */
export const offer = (input: {
  readonly account: string | undefined;
  readonly function: string;
  readonly shown: Readonly<Record<string, unknown>>;
  readonly kept?: Readonly<Record<string, string>>;
  readonly total: number;
}) =>
  store.offer({
    account: input.account,
    kept: input.kept ?? {},
    shown: input.shown,
    spec: { id: input.function },
    total: input.total,
  });

/** This worker's failure for a quote the package refused. */
const asOwn = (
  refused: QuoteRefused,
  parts: Readonly<Record<string, Part>>
): QuoteGone | Changed =>
  refused.reason === "changed"
    ? new Changed({
        detail: "the quote given is not the one that was offered",
        what: [
          ...new Set(refused.changed.map((field) => parts[field] ?? "cart")),
        ],
      })
    : new QuoteGone({ quote: refused.quote, why: refused.reason });

/**
 * Spend a quote: a person allowed this very call, and the quote is the one offered to this
 * function and account, unchanged, unused and unexpired; it is used up now. Of two calls with one
 * quote only the first gets it. What comes back carries the person's approval as `approval`, for
 * the request that spends (src/migros/approved.ts).
 */
export const spend = <S extends ApprovalSpec>(
  spec: S,
  given: {
    readonly account?: string | undefined;
    readonly quote: string;
    readonly total: number;
  },
  shown: Readonly<Record<string, unknown>>,
  parts: Readonly<Record<string, Part>>
) =>
  store
    .spend(spec, given, shown)
    .pipe(
      Effect.catchTag("QuoteRefused", (refused) =>
        Effect.fail(asOwn(refused, parts))
      )
    );

/** Forget quotes past their expiry, so the scope does not grow. */
export const sweepQuotes = Effect.asVoid(store.sweep());
