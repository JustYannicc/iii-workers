import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { digest } from "./history-ids.ts";
import type { HistoryStoreExecute } from "./history-store.ts";
import { privateHttp } from "./manager-history.ts";

const price = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const rates = {
  input: price,
  output: price,
  cache_read: Schema.optionalKey(price),
  cache_write: Schema.optionalKey(price),
};
const size = Schema.Int.check(Schema.isGreaterThan(0));
const ModelCost = Schema.Struct({
  ...rates,
  tiers: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...rates,
        tier: Schema.Struct({ type: Schema.Literal("context"), size }),
      })
    )
  ),
  context_over_200k: Schema.optionalKey(Schema.Struct(rates)),
});
export type Cost = typeof ModelCost.Type;
export const rateFor = (cost: Cost, input: number) => {
  if (cost.tiers === undefined || cost.tiers.length === 0) {
    return input > 200_000 ? (cost.context_over_200k ?? cost) : cost;
  }
  let threshold = 0;
  let selected: Cost = cost;
  for (const rate of cost.tiers) {
    if (input > rate.tier.size && rate.tier.size > threshold) {
      threshold = rate.tier.size;
      selected = rate;
    }
  }
  return selected;
};
const Catalogue = Schema.Record(
  Schema.String,
  Schema.Struct({
    models: Schema.Record(
      Schema.String,
      Schema.Struct({
        cost: Schema.optionalKey(Schema.Unknown),
        limit: Schema.optionalKey(Schema.Unknown),
      })
    ),
  })
);
const CachedPrices = Schema.Array(
  Schema.Tuple([Schema.String, Schema.String, ModelCost])
);
type PriceEntry = (typeof CachedPrices.Type)[number];
const decodePrices = Schema.decodeUnknownSync(
  Schema.fromJsonString(CachedPrices)
);
const decodeCachedText = Schema.decodeUnknownOption(Schema.String);
const labProviders = new Map([
  ["codex", "openai"],
  ["claude", "anthropic"],
  ["gemini", "google"],
]);

const catalog = (url: string) => digest(url);
const parseCost = Schema.decodeUnknownOption(ModelCost);
const parseLimit = Schema.decodeUnknownOption(
  Schema.Struct({ context: size, output: size })
);

const loadPrices = (url: string, timeout: number) =>
  privateHttp(
    HttpClient.get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Catalogue)),
      Effect.map((data) => {
        const entries: PriceEntry[] = [];
        const modelsById = new Map<string, Map<string, ModelInfo>>();
        for (const [provider, { models }] of Object.entries(data)) {
          for (const [model, { cost, limit }] of Object.entries(models)) {
            const id = model.toLowerCase();
            const maximum = Option.getOrUndefined(parseLimit(limit));
            const parsed = Option.getOrUndefined(parseCost(cost));
            if (parsed !== undefined) {
              entries.push([provider, id, parsed]);
            }
            if (maximum !== undefined || parsed !== undefined) {
              const vendors =
                modelsById.get(id) ?? new Map<string, ModelInfo>();
              vendors.set(provider, { limit: maximum, cost: parsed });
              modelsById.set(id, vendors);
            }
          }
        }
        return { entries, modelsById };
      }),
      Effect.timeoutOption(`${timeout} seconds`),
      Effect.catch(() => Effect.succeed({ _tag: "None" } as const))
    )
  );

export const refreshPrices = (
  store: HistoryStoreExecute,
  url: string,
  timeout: number,
  now: number
) =>
  Effect.gen(function* refresh() {
    const key = catalog(url);
    if (!(yield* store("claimPriceRefresh", key, now))) {
      return;
    }
    const prices = yield* loadPrices(url, timeout);
    const entries = prices._tag === "Some" ? prices.value.entries : [];
    yield* store(
      "savePrices",
      key,
      entries.length === 0 ? null : JSON.stringify(entries),
      now
    );
  });

const readCachedPrices = (db: DatabaseSync, url: string) => {
  const row = db
    .prepare("SELECT data FROM prices WHERE catalog = ?")
    .get(catalog(url));
  return Option.match(decodeCachedText(row?.data), {
    onNone: () => [],
    onSome: decodePrices,
  });
};

const lookup = <A>(entries: readonly (readonly [string, string, A])[]) => {
  const models = new Map<string, Map<string, A>>();
  for (const [provider, model, cost] of entries) {
    const vendors = models.get(model) ?? new Map<string, A>();
    vendors.set(provider, cost);
    models.set(model, vendors);
  }
  return (lab: string, id: string): A | undefined => {
    const model = id.toLowerCase();
    const vendors = models.get(model);
    const provider = labProviders.get(lab) ?? lab;
    const first = vendors?.values().next().value;
    return vendors?.get(provider) ?? (vendors?.size === 1 ? first : undefined);
  };
};
export type Prices = ReturnType<typeof readPrices>;

export const readPrices = (db: DatabaseSync, url: string) =>
  lookup(readCachedPrices(db, url));

interface ModelInfo {
  readonly limit:
    | { readonly context: number; readonly output: number }
    | undefined;
  readonly cost: Cost | undefined;
}

const providerFor = (id: string) => {
  if (/^(?:gpt|o[0-9]+)(?:-|$)/u.test(id)) {
    return "openai";
  }
  const family = id.split("-")[0] ?? "";
  return labProviders.get(family);
};

const quotes =
  (modelsById: ReadonlyMap<string, ReadonlyMap<string, ModelInfo>>) =>
  (model: string) => {
    const id = model.toLowerCase();
    const vendors = modelsById.get(id);
    if (vendors === undefined) {
      return;
    }
    const primary = vendors.get(providerFor(id) ?? "");
    const candidates =
      primary === undefined ? [...vendors.values()] : [primary];
    const costs = candidates.flatMap((item) =>
      item.cost === undefined ? [] : [item.cost]
    );
    const limit = candidates.some((item) => item.limit === undefined)
      ? undefined
      : {
          context: Math.max(
            ...candidates.map((item) => item.limit?.context ?? 0)
          ),
          output: Math.max(
            ...candidates.map((item) => item.limit?.output ?? 0)
          ),
        };
    return { costs, limit };
  };

export type ModelQuote = ReturnType<ReturnType<typeof quotes>>;

/** The door has no account lab. For ambiguous ids compare all candidate prices. */
export const modelPrices = (url: string, timeout: number) =>
  loadPrices(url, timeout).pipe(
    Effect.map((result) =>
      result._tag === "None" || result.value.modelsById.size === 0
        ? undefined
        : quotes(result.value.modelsById)
    )
  );
