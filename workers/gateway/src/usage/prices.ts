import type { DatabaseSync } from "node:sqlite";

import { Clock, Effect, Option, Schema } from "effect";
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
const Limit = Schema.Struct({ context: size, output: size });
const CachedPrices = Schema.Array(
  Schema.Tuple([Schema.String, Schema.String, ModelCost])
);
const Limits = Schema.Array(
  Schema.Tuple([Schema.String, Schema.String, Limit])
);
const Snapshot = Schema.Struct({
  fetchedAt: Schema.String,
  entries: CachedPrices,
  limits: Limits,
});
type PriceEntry = (typeof CachedPrices.Type)[number];
type SnapshotData = typeof Snapshot.Type;
const decodeSnapshot = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Snapshot, CachedPrices]))
);
const decodeCachedText = Schema.decodeUnknownOption(Schema.String);
const labProviders = new Map([
  ["codex", "openai"],
  ["claude", "anthropic"],
  ["gemini", "google"],
]);

const catalog = (url: string) => digest(url);
const parseCost = Schema.decodeUnknownOption(ModelCost);
const parseLimit = Schema.decodeUnknownOption(Limit);

const loadPrices = (url: string, timeout: number) =>
  privateHttp(
    HttpClient.get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Catalogue)),
      Effect.map((data) => {
        const entries: PriceEntry[] = [];
        const limits: (typeof Limits.Type)[number][] = [];
        for (const [provider, { models }] of Object.entries(data)) {
          for (const [model, { cost, limit }] of Object.entries(models)) {
            const id = model.toLowerCase();
            const maximum = Option.getOrUndefined(parseLimit(limit));
            const parsed = Option.getOrUndefined(parseCost(cost));
            if (parsed !== undefined) {
              entries.push([provider, id, parsed]);
            }
            if (maximum !== undefined) {
              limits.push([provider, id, maximum]);
            }
          }
        }
        return { entries, limits };
      }),
      Effect.flatMap((data) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => ({
            ...data,
            fetchedAt: new Date(now).toISOString(),
          }))
        )
      ),
      Effect.timeoutOption(`${timeout} seconds`),
      Effect.catch(() => Effect.succeed(Option.none<SnapshotData>()))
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
    const data = Option.getOrUndefined(prices);
    yield* store(
      "savePrices",
      key,
      data !== undefined && data.entries.length > 0
        ? JSON.stringify(data)
        : null,
      now
    );
  });

// Only serializable price data crosses the history worker boundary.
export const priceSnapshot = (db: DatabaseSync | null, url: string) => {
  const row = db
    ?.prepare("SELECT data FROM prices WHERE catalog = ?")
    .get(catalog(url));
  const text = Option.getOrUndefined(decodeCachedText(row?.data));
  if (text === undefined) {
    return;
  }
  const data = Option.getOrUndefined(decodeSnapshot(text));
  if (data === undefined) {
    return;
  }
  // Older history files stored only priced rows, without limits or a fetch time.
  return "fetchedAt" in data
    ? data
    : { entries: data, limits: [], fetchedAt: null };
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
  lookup(priceSnapshot(db, url)?.entries ?? []);

interface ModelInfo {
  limit?: typeof Limit.Type;
  cost?: Cost;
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
    return {
      costs,
      limit,
      claude:
        providerFor(id) === "anthropic" ||
        (primary === undefined && vendors.has("anthropic")),
    };
  };

export type ModelQuote = ReturnType<ReturnType<typeof quotes>>;

export const fromSnapshot = (data: ReturnType<typeof priceSnapshot>) => {
  if (data === undefined || data.entries.length === 0) {
    return;
  }
  const models = new Map<string, Map<string, ModelInfo>>();
  const entry = (provider: string, model: string) => {
    const vendors = models.get(model) ?? new Map<string, ModelInfo>();
    const info: ModelInfo = vendors.get(provider) ?? {};
    vendors.set(provider, info);
    models.set(model, vendors);
    return info;
  };
  for (const [provider, id, cost] of data.entries) {
    entry(provider, id).cost = cost;
  }
  for (const [provider, id, limit] of data.limits) {
    entry(provider, id).limit = limit;
  }
  return { lookup: quotes(models), fetchedAt: data.fetchedAt };
};

export const modelPrices = (url: string, timeout: number) =>
  loadPrices(url, timeout).pipe(
    Effect.map((result) => fromSnapshot(Option.getOrUndefined(result)))
  );
