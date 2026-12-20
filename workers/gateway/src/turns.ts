// Each relayed turn is one invocation of gateway::turn (one trace, one wide event); the turns of
// one conversation add up to one more wide event, when the conversation has been quiet an hour.
import { Effect } from "effect";
import { withLogger } from "evlog/effect";
import { defineSession, EvlogLogger, implement } from "iii-effect";

import { present } from "./fields.ts";
import { turn } from "./turn-contract.ts";
import type { TurnFacts } from "./turn-contract.ts";

// A warm-up gets its own wide event so observers counting gateway::turn never count it.
export const recordPreparation = (facts: TurnFacts) =>
  Effect.void.pipe(
    withLogger("gateway.preparation", {
      fields: { gateway: { preparation: facts } },
    })
  );

export const conversation = defineSession({
  idle: "60 minutes",
  name: "conversation",
});

const annotateEstimate = (facts: TurnFacts) =>
  Effect.annotateCurrentSpan({
    usageEstimated: true,
    estimateReason: facts.estimateReason,
    chargedInput: facts.chargedInput ?? "unknown",
    chargedOutput: facts.chargedOutput ?? "unknown",
    estimatedUsd: facts.estimatedUsd ?? "unknown",
  });

const conversationTokens = (facts: TurnFacts) => {
  if (facts.outcome === "interrupted") {
    return facts.tokens ?? {};
  }
  return {
    cacheRead: facts.tokens?.cacheRead ?? 0,
    cacheWrite: facts.tokens?.cacheWrite ?? 0,
    ...(facts.usageEstimated
      ? { input: facts.chargedInput ?? 0, output: facts.chargedOutput ?? 0 }
      : { input: facts.tokens?.input ?? 0, output: facts.tokens?.output ?? 0 }),
  };
};

export const turnLive = implement(turn, (facts) =>
  Effect.gen(function* recordTurn() {
    const log = yield* EvlogLogger;
    log.set({ gateway: { turn: facts } });
    if (facts.pricesStale) {
      yield* Effect.annotateCurrentSpan({
        pricesStale: true,
        pricesSince: facts.pricesSince ?? "unknown",
      });
    }
    if (facts.usageEstimated) {
      yield* annotateEstimate(facts);
    }
    // A conversation is its model turns and its failures. Listing models and the token counts the
    // proxy does not offer (404) keep their own event and do not count.
    const status = facts.status ?? 0;
    const failed =
      facts.outcome !== "completed" || status === 429 || status >= 500;
    if (
      !facts.websocket &&
      facts.model === undefined &&
      !failed &&
      !facts.usageEstimated
    ) {
      return {};
    }
    yield* conversation.set(facts.conversation, {
      conversation: {
        client: facts.client,
        instance: facts.instance,
        ...present({ model: facts.model, tool: facts.tool }),
      },
    });
    yield* conversation.add(facts.conversation, {
      [facts.usageEstimated ? "estimatedUsage" : "usage"]: {
        durationMs: facts.durationMs,
        failed: failed ? 1 : 0,
        ...conversationTokens(facts),
        turns: 1,
      },
    });
    return {};
  })
);
