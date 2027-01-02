import { BigDecimal, Effect, Schema } from "effect";

import { EstimateReason, Reasons } from "./cap-contract.ts";
import type { KeyCap } from "./cap-settings.ts";
import type { Reading } from "./cap-usage.ts";
import { present } from "./fields.ts";

const zero = BigDecimal.fromBigInt(0n);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Amounts = Schema.Struct({
  requests: count,
  tokens: Schema.NullOr(count),
  costUsd: Schema.NullOr(
    Schema.BigDecimalFromString.check(
      Schema.isGreaterThanOrEqualToBigDecimal(zero)
    )
  ),
});
type Totals = typeof Amounts.Type;
export const Tally = Schema.Struct({
  measured: Amounts,
  estimated: Amounts,
  byReason: Schema.Struct({
    ...Reasons.fields,
    // Existing rows predate separate cancellation charges.
    client_cancelled: count.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(0))
    ),
  }),
  pricesSince: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type Breakdown = typeof Tally.Type;
const empty = { requests: 0, tokens: 0, costUsd: zero };
export const emptyTally: Breakdown = {
  measured: empty,
  estimated: empty,
  byReason: {
    unknown_model: 0,
    client_cancelled: 0,
    unknown_limits: 0,
    unknown_price: 0,
    usage_unreadable: 0,
  },
};

const plus = (left: Totals, right: Totals): Totals => ({
  requests: left.requests + right.requests,
  tokens:
    left.tokens === null || right.tokens === null
      ? null
      : Math.min(Number.MAX_SAFE_INTEGER, left.tokens + right.tokens),
  costUsd:
    left.costUsd === null || right.costUsd === null
      ? null
      : BigDecimal.sum(left.costUsd, right.costUsd),
});

export type CapLimit = "requests" | "tokens" | "costUsd";

export const reached = (
  cap: KeyCap,
  tally: Breakdown,
  pending: number
): CapLimit | undefined => {
  const total = plus(tally.measured, tally.estimated);
  if (cap.requests !== undefined && total.requests + pending >= cap.requests) {
    return "requests";
  }
  if (
    cap.tokens !== undefined &&
    (total.tokens === null || total.tokens >= cap.tokens)
  ) {
    return "tokens";
  }
  if (
    cap.costUsd !== undefined &&
    (total.costUsd === null ||
      BigDecimal.isGreaterThanOrEqualTo(
        total.costUsd,
        BigDecimal.fromNumberUnsafe(cap.costUsd)
      ))
  ) {
    return "costUsd";
  }
  return undefined;
};

// Persist only the amounts that enter the daily tally, never the request or model.
export const Charge = Schema.Struct({
  tokens: Amounts.fields.tokens,
  costUsd: Amounts.fields.costUsd,
  estimateReason: Schema.optionalKey(EstimateReason),
  pricesSince: Tally.fields.pricesSince,
});
export type SavedCharge = typeof Charge.Type;

export const chargeOf = (turn: Reading): SavedCharge => ({
  tokens: turn.tokens,
  costUsd: turn.costUsd,
  ...present({
    estimateReason: turn.facts.estimateReason,
    pricesSince: turn.facts.pricesSince,
  }),
});

export const unknownCharge: SavedCharge = {
  tokens: null,
  costUsd: null,
  estimateReason: "usage_unreadable",
};

export const addTurn = (tally: Breakdown, turn: SavedCharge): Breakdown => {
  const { estimateReason: reason, pricesSince } = turn;
  const current = pricesSince === undefined ? tally : { ...tally, pricesSince };
  const amount = { requests: 1, tokens: turn.tokens, costUsd: turn.costUsd };
  if (reason === undefined) {
    return { ...current, measured: plus(tally.measured, amount) };
  }
  return {
    ...current,
    estimated: plus(tally.estimated, amount),
    byReason: { ...tally.byReason, [reason]: tally.byReason[reason] + 1 },
  };
};

const spent = (totals: Totals) => ({
  ...totals,
  costUsd:
    totals.costUsd === null ? null : BigDecimal.toNumberUnsafe(totals.costUsd),
});
export const splitSpend = (tally: Breakdown) => {
  const split = {
    measured: spent(tally.measured),
    estimated: { ...spent(tally.estimated), byReason: tally.byReason },
  };
  return tally.pricesSince === undefined
    ? split
    : { ...split, pricesStale: true as const, pricesSince: tally.pricesSince };
};
