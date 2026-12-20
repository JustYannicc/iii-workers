// The front door reads the same catalogue as history, without depending on a history import.
import { BigDecimal, Effect, Exit, Option } from "effect";
import { HttpClient } from "effect/http";

import type { Reason } from "./cap-contract.ts";
import type { UsageBound } from "./cap-request.ts";
import { HistoryPricesUrl } from "./environment.ts";
import { settings } from "./settings.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { modelPrices, rateFor } from "./usage/prices.ts";
import type { Cost, ModelQuote } from "./usage/prices.ts";

const zero = BigDecimal.fromBigInt(0n);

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
  return yield* Effect.cachedWithTTL(read, (exit) =>
    Exit.isSuccess(exit) && exit.value !== undefined ? "1 day" : "30 seconds"
  );
});

// USD per million tokens. Keep decimal sums through the limit comparison.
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
  const ordinary = facts.path.endsWith("/messages")
    ? input
    : input - cacheRead - cacheWrite;
  const totalInput = ordinary + cacheRead + cacheWrite;
  if (ordinary < 0 || !Number.isSafeInteger(totalInput + output)) {
    return;
  }
  return { ordinary, input: totalInput, output, cacheRead, cacheWrite };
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
            charge(usage.ordinary, rate.input),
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
    ...(input === null || output === null || measured(facts) !== undefined
      ? facts
      : { ...facts, tokens: { input, output } }),
    usageEstimated: true,
    estimateReason,
    chargedInput: input,
    chargedOutput: output,
    estimatedUsd: costUsd === null ? null : BigDecimal.toNumberUnsafe(costUsd),
  },
  tokens: input === null || output === null ? null : input + output,
  costUsd,
});

// CLIProxyAPI may return an error after an upstream execution, even after publishing
// usage. Only routes that cannot run a generation are free solely by their shape.
const free = (facts: TurnFacts) =>
  facts.websocket
    ? facts.status !== undefined && facts.status >= 400
    : facts.path === "/v1/messages/count_tokens" ||
      (facts.method === "GET" &&
        /^\/v1(?:beta)?\/models(?:\/[^/]+)?$/u.test(facts.path));

const gemini = /^\/v1beta\/models\/(?<model>[^/:]+):/u;

const estimateBound = (
  facts: TurnFacts,
  bound: UsageBound,
  entry: ModelQuote
) => {
  const reason = facts.websocket ? "socket_without_usage" : "usage_unreadable";
  if (entry === undefined) {
    return estimated(
      facts,
      facts.websocket ? reason : "unknown_model",
      null,
      null,
      null
    );
  }
  if (
    entry.limit === undefined ||
    (!facts.websocket && bound.candidates === undefined)
  ) {
    return estimated(facts, "unknown_limits", null, null, null);
  }
  const { context, output: ceiling } = entry.limit;
  const input = facts.websocket
    ? Math.max(context, bound.input ?? 0)
    : (bound.input ?? context);
  const output = facts.websocket
    ? Math.max(ceiling, bound.output ?? 0)
    : ceiling * (bound.candidates ?? 1);
  if (!Number.isSafeInteger(input + output)) {
    return estimated(facts, "unknown_limits", null, null, null);
  }
  const costUsd = priceOf(entry.costs, input, output);
  return estimated(
    facts,
    costUsd === null ? "unknown_price" : reason,
    input,
    output,
    costUsd
  );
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
    const model =
      facts.model ?? gemini.exec(facts.path)?.groups?.model ?? bound.model;
    const catalogue = model === undefined ? undefined : yield* prices;
    const entry = model === undefined ? undefined : catalogue?.(model);
    const usage = measured(facts);
    if (usage !== undefined) {
      const { input, output } = usage;
      const costUsd = priceOf(entry?.costs ?? [], input, output, usage);
      return costUsd === null
        ? estimated(facts, "unknown_price", input, output, null)
        : { facts, tokens: input + output, costUsd };
    }
    return estimateBound(facts, bound, entry);
  });
