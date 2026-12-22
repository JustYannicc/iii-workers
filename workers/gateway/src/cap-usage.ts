import { BigDecimal, Effect } from "effect";

import type { Reason } from "./cap-contract.ts";
import { quoteFor } from "./cap-prices.ts";
import type { turnPrices } from "./cap-prices.ts";
import type { UsageBound } from "./cap-request.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { rateFor } from "./usage/prices.ts";
import type { Cost, ModelQuote } from "./usage/prices.ts";

const zero = BigDecimal.fromBigInt(0n);

// USD per million tokens. Keep decimal sums through the limit comparison.
const charge = (tokens: number, dollars: number) =>
  BigDecimal.multiply(
    BigDecimal.make(BigInt(tokens), 6),
    BigDecimal.fromNumberUnsafe(dollars)
  );

const measured = (
  facts: TurnFacts,
  claude: boolean,
  output: number | undefined
) => {
  const { input, cacheRead = 0, cacheWrite = 0 } = facts.tokens ?? {};
  if (input === undefined || output === undefined) {
    return;
  }
  const ordinary = facts.path.endsWith("/messages")
    ? input
    : input - cacheRead - cacheWrite;
  const totalInput = ordinary + cacheRead + cacheWrite;
  if (ordinary < 0 || !Number.isSafeInteger(totalInput + output)) {
    return;
  }
  // Claude may fold creation into input_tokens on the Responses route.
  const folded =
    claude &&
    facts.path === "/v1/responses" &&
    facts.tokens?.cacheWrite === undefined;
  return { ordinary, input: totalInput, output, cacheRead, cacheWrite, folded };
};

const priceOf = (
  costs: readonly Cost[],
  input: number,
  output: number,
  usage?: NonNullable<ReturnType<typeof measured>>
) => {
  let maximum: BigDecimal.BigDecimal | null = null;
  for (const cost of costs) {
    const rate = rateFor(cost, input);
    const prompt =
      usage === undefined
        ? charge(
            input,
            Math.max(rate.input, rate.cache_write ?? 0, rate.cache_read ?? 0)
          )
        : BigDecimal.sumAll([
            charge(
              usage.ordinary,
              usage.folded
                ? Math.max(rate.input, rate.cache_write ?? 0)
                : rate.input
            ),
            charge(usage.cacheRead, rate.cache_read ?? rate.input),
            charge(usage.cacheWrite, rate.cache_write ?? rate.input),
          ]);
    const amount = BigDecimal.sum(prompt, charge(output, rate.output));
    maximum = maximum === null ? amount : BigDecimal.max(maximum, amount);
  }
  return maximum;
};

export interface Reading {
  readonly facts: TurnFacts;
  readonly tokens: number | null;
  readonly costUsd: BigDecimal.BigDecimal | null;
}

const estimated = (
  facts: TurnFacts,
  estimateReason: Reason,
  input: number | null,
  output: number | null,
  costUsd: BigDecimal.BigDecimal | null
): Reading => ({
  facts: {
    ...facts,
    usageEstimated: true,
    estimateReason,
    chargedInput: input,
    chargedOutput: output,
    estimatedUsd: costUsd === null ? null : BigDecimal.toNumberUnsafe(costUsd),
  },
  tokens: input === null || output === null ? null : input + output,
  costUsd,
});

const gemini = /^\/v1beta\/models\/(?<model>[^/:]+):/u;
const free = (facts: TurnFacts) =>
  facts.upstreamSent === false ||
  facts.path === "/v1/messages/count_tokens" ||
  (gemini.test(facts.path) && facts.path.endsWith(":countTokens")) ||
  (facts.method === "GET" &&
    /^\/v1(?:beta)?\/models(?:\/[^/]+)?$/u.test(facts.path)) ||
  (facts.status !== undefined &&
    facts.status >= 400 &&
    facts.status < 500 &&
    facts.outcome === "completed");

const outputBound = (bound: UsageBound, entry: ModelQuote) => {
  if (entry?.limit === undefined || bound.candidates === undefined) {
    return null;
  }
  const output = entry.limit.output * bound.candidates;
  return Number.isSafeInteger(output) ? output : null;
};

const estimateBound = (
  facts: TurnFacts,
  bound: UsageBound,
  entry: ModelQuote
) => {
  if (entry === undefined) {
    return estimated(facts, "unknown_model", null, null, null);
  }
  const output = outputBound(bound, entry);
  if (entry.limit === undefined || output === null) {
    return estimated(facts, "unknown_limits", null, null, null);
  }
  const input = bound.input ?? entry.limit.context;
  if (!Number.isSafeInteger(input + output)) {
    return estimated(facts, "unknown_limits", null, null, null);
  }
  const costUsd = priceOf(entry.costs, input, output);
  return estimated(
    facts,
    costUsd === null ? "unknown_price" : "usage_unreadable",
    input,
    output,
    costUsd
  );
};

const measuredCharge = (
  facts: TurnFacts,
  usage: NonNullable<ReturnType<typeof measured>>,
  entry: ModelQuote
): Reading => {
  const { input, output } = usage;
  const costUsd = priceOf(entry?.costs ?? [], input, output, usage);
  return costUsd === null
    ? estimated(facts, "unknown_price", input, output, null)
    : { facts, tokens: input + output, costUsd };
};

const cancelledOutput = (
  facts: TurnFacts,
  bound: UsageBound,
  entry: ModelQuote
) => {
  const budget =
    bound.unreadableReasoning === true ? outputBound(bound, entry) : 0;
  if (budget === null) {
    return null;
  }
  const streamed = bound.streamedOutput ?? facts.tokens?.output ?? 0;
  return (
    streamed +
    Math.max(bound.reasoning ?? 0, budget, bound.reportedReasoning ?? 0)
  );
};

const cancelled = (
  facts: TurnFacts,
  bound: UsageBound,
  entry: ModelQuote
): Reading => {
  const output = cancelledOutput(facts, bound, entry);
  const usage =
    (facts.tokens?.input ?? 0) > 0
      ? measured(facts, entry?.claude ?? false, output ?? 0)
      : undefined;
  const input = usage?.input ?? bound.input ?? entry?.limit?.context ?? null;
  if (output === null || !Number.isSafeInteger(output + (input ?? 0))) {
    return estimated(facts, "client_cancelled", input, null, null);
  }
  const costUsd =
    input === null ? null : priceOf(entry?.costs ?? [], input, output, usage);
  return estimated(facts, "client_cancelled", input, output, costUsd);
};

const chargeTurn = (facts: TurnFacts, bound: UsageBound, entry: ModelQuote) => {
  // CLIProxyAPI may withhold headers throughout prefill and reasoning.
  // A listener cut uses the same charge as a caller disconnect. A stream
  // that already reported an error has no cancellation reading and keeps
  // the upstream failure bound.
  if (
    facts.outcome === "client-gone" ||
    (facts.outcome === "interrupted" &&
      (!facts.streamed || bound.streamedOutput !== undefined))
  ) {
    return cancelled(facts, bound, entry);
  }
  if (facts.outcome !== "completed" || (facts.status ?? 0) >= 500) {
    return estimateBound(facts, bound, entry);
  }
  const usage = measured(facts, entry?.claude ?? false, facts.tokens?.output);
  return usage === undefined
    ? estimateBound(facts, bound, entry)
    : measuredCharge(facts, usage, entry);
};

// Request fields are for the private lookup only. Never put them on the event.
export const readTurn = (
  facts: TurnFacts,
  bound: UsageBound,
  prices: Effect.Success<typeof turnPrices>
) =>
  Effect.gen(function* read() {
    if (free(facts)) {
      return { facts, tokens: 0, costUsd: zero };
    }
    const names = [
      facts.model,
      gemini.exec(facts.path)?.groups?.model,
      bound.model,
      bound.catalogueModel,
    ];
    const catalogue = names.some((name) => name !== undefined)
      ? yield* prices
      : undefined;
    const entry = quoteFor(catalogue, names);
    const result = chargeTurn(facts, bound, entry);
    if (catalogue?.stale === true && result.costUsd !== null) {
      return {
        ...result,
        facts: {
          ...result.facts,
          pricesStale: true as const,
          pricesSince: catalogue.fetchedAt,
        },
      };
    }
    return result;
  });
