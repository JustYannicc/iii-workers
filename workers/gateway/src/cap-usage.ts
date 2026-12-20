// A turn can tell us how much of one allowance was spent even if another is unknown.
import { BigDecimal, Effect, Option, Schema } from "effect";
import { HttpClient } from "effect/http";

import type { KeyCap } from "./cap-settings.ts";
import { HistoryPricesUrl } from "./environment.ts";
import { settings } from "./settings.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { modelPrices } from "./usage/prices.ts";
import type { Prices } from "./usage/prices.ts";

const zero = BigDecimal.fromBigInt(0n);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Tally = Schema.Struct({
  requests: count,
  tokens: Schema.NullOr(count),
  costUsd: Schema.NullOr(
    Schema.BigDecimalFromString.check(
      Schema.isGreaterThanOrEqualToBigDecimal(zero)
    )
  ),
});
type Totals = typeof Tally.Type;

export const emptyTally: Totals = { requests: 0, tokens: 0, costUsd: zero };

export const reached = (cap: KeyCap, tally: Totals) =>
  (cap.requests !== undefined && tally.requests >= cap.requests) ||
  (cap.tokens !== undefined &&
    (tally.tokens === null || tally.tokens >= cap.tokens)) ||
  (cap.costUsd !== undefined &&
    (tally.costUsd === null ||
      BigDecimal.isGreaterThanOrEqualTo(
        tally.costUsd,
        BigDecimal.fromNumberUnsafe(cap.costUsd)
      )));

// Only a capped turn can trigger this read. The catalogue request carries no turn data.
export const turnPrices = Effect.gen(function* turnPrices() {
  const http = yield* Effect.serviceOption(HttpClient.HttpClient);
  const url = yield* HistoryPricesUrl;
  const read = Effect.gen(function* read() {
    if (Option.isNone(http)) {
      return;
    }
    const { requestSeconds } = yield* settings.get;
    return yield* modelPrices(url, requestSeconds).pipe(
      Effect.provideService(HttpClient.HttpClient, http.value)
    );
  });
  return yield* Effect.cachedWithTTL(read, "1 day");
});

// The catalogue quotes dollars per million tokens. Keep decimal sums through the comparison.
const charge = (tokens: number, dollars: number) =>
  BigDecimal.multiply(
    BigDecimal.make(BigInt(tokens), 6),
    BigDecimal.fromNumberUnsafe(dollars)
  );

const measured = (facts: TurnFacts) => {
  const { input, output, cacheRead = 0, cacheWrite = 0 } = facts.tokens ?? {};
  if (
    facts.outcome !== "completed" ||
    input === undefined ||
    output === undefined
  ) {
    return;
  }
  // Messages reports ordinary input separately. OpenAI includes cache reads in input.
  const messages = facts.path.endsWith("/messages");
  const uncached = messages ? input : input - cacheRead - cacheWrite;
  const total = uncached + cacheRead + cacheWrite + output;
  if (uncached < 0 || !Number.isSafeInteger(total)) {
    return;
  }
  return { cacheRead, cacheWrite, uncached, output, total };
};

const estimate = (
  usage: NonNullable<ReturnType<typeof measured>>,
  model: string,
  prices: Prices
) => {
  // No account label comes with a turn. Prefer the model's own catalogue, otherwise
  // prices.ts requires a unique match.
  const provider = model.toLowerCase().split("-")[0] ?? "";
  const lab = provider === "gpt" ? "openai" : provider;
  const price = prices(lab, model);
  if (price === undefined) {
    return null;
  }
  return BigDecimal.sumAll([
    charge(usage.uncached, price.input),
    charge(usage.output, price.output),
    charge(usage.cacheRead, price.cache_read ?? price.input),
    charge(usage.cacheWrite, price.cache_write ?? price.input),
  ]);
};

export const addTurn = (
  tally: Totals,
  facts: TurnFacts,
  prices: Effect.Success<typeof turnPrices>
) =>
  Effect.gen(function* add() {
    const requests = tally.requests + 1;
    // Listing models is a request but never generates tokens.
    if (
      facts.method === "GET" &&
      !facts.websocket &&
      (facts.path === "/v1/models" || facts.path === "/v1beta/models")
    ) {
      return { ...tally, requests };
    }
    const usage = measured(facts);
    if (usage === undefined) {
      return { requests, tokens: null, costUsd: null };
    }
    const tokens = tally.tokens === null ? null : tally.tokens + usage.total;
    const catalogue =
      facts.model === undefined || tally.costUsd === null
        ? undefined
        : yield* prices;
    const cost =
      catalogue === undefined || facts.model === undefined
        ? null
        : estimate(usage, facts.model, catalogue);
    const costUsd =
      cost === null || tally.costUsd === null
        ? null
        : BigDecimal.sum(tally.costUsd, cost);
    return { requests, tokens, costUsd };
  });
