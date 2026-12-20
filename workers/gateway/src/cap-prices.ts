import { Effect, Exit, Option } from "effect";
import { HttpClient } from "effect/http";

import { HistoryPricesUrl } from "./environment.ts";
import { settings } from "./settings.ts";
import { HistoryStore } from "./usage/history-store.ts";
import { fromSnapshot, modelPrices } from "./usage/prices.ts";

// Keep the last successful read separate from the time of the last attempt.
// A failed refresh must not make a known price disappear until midnight.
export const turnPrices = Effect.gen(function* turnPrices() {
  const http = yield* Effect.serviceOption(HttpClient.HttpClient);
  const history = yield* Effect.serviceOption(HistoryStore);
  const url = yield* HistoryPricesUrl;
  let lastGood: ReturnType<typeof fromSnapshot>;
  const read = Effect.gen(function* read() {
    const { requestSeconds } = yield* settings.get;
    const fresh = Option.isNone(http)
      ? undefined
      : yield* modelPrices(url, requestSeconds).pipe(
          Effect.provideService(HttpClient.HttpClient, http.value)
        );
    if (fresh !== undefined) {
      lastGood = fresh;
      return { ...fresh, stale: false };
    }
    if (lastGood === undefined && Option.isSome(history)) {
      const snapshot = yield* history
        .value("priceSnapshot", url)
        .pipe(Effect.option);
      lastGood = fromSnapshot(Option.getOrUndefined(snapshot));
    }
    return lastGood === undefined ? undefined : { ...lastGood, stale: true };
  });
  return yield* Effect.cachedWithTTL(read, (exit) =>
    Exit.isSuccess(exit) && exit.value?.stale === false ? "1 day" : "30 seconds"
  );
});

export type TurnCatalogue = Effect.Success<Effect.Success<typeof turnPrices>>;

// The proxy can name a routed model or a dated version in its answer. Check
// every distinct known id, without putting the caller's choice on the event.
export const quoteFor = (
  catalogue: TurnCatalogue,
  names: readonly (string | undefined)[]
) => {
  const models = [...new Set(names)].flatMap((name) => {
    const quote = name === undefined ? undefined : catalogue?.lookup(name);
    return quote === undefined ? [] : [quote];
  });
  if (models.length === 0) {
    return;
  }
  const limits = models.flatMap((model) =>
    model.limit === undefined ? [] : [model.limit]
  );
  return {
    costs: models.flatMap((model) => model.costs),
    limit:
      limits.length === 0
        ? undefined
        : {
            context: Math.max(...limits.map((limit) => limit.context)),
            output: Math.max(...limits.map((limit) => limit.output)),
          },
    claude: models.some((model) => model.claude),
  };
};
