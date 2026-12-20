import { BigDecimal, Effect, Schema } from "effect";

import { Reasons } from "./cap-contract.ts";
import type { KeyCap } from "./cap-settings.ts";
import type { Reading } from "./cap-usage.ts";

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

export const reached = (cap: KeyCap, tally: Breakdown, pending: number) => {
  const total = plus(tally.measured, tally.estimated);
  return (
    (cap.requests !== undefined && total.requests + pending >= cap.requests) ||
    (cap.tokens !== undefined &&
      (total.tokens === null || total.tokens >= cap.tokens)) ||
    (cap.costUsd !== undefined &&
      (total.costUsd === null ||
        BigDecimal.isGreaterThanOrEqualTo(
          total.costUsd,
          BigDecimal.fromNumberUnsafe(cap.costUsd)
        )))
  );
};

export const addTurn = (tally: Breakdown, turn: Reading): Breakdown => {
  const { estimateReason: reason, pricesSince } = turn.facts;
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
