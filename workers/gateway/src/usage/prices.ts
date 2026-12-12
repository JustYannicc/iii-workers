import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { claimPriceRefresh, localHistory, savePrices } from "./history-db.ts";
import { digest } from "./history-ids.ts";
import { privateHttp } from "./manager-history.ts";

const price = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const ModelCost = Schema.Struct({
  input: price,
  output: price,
  cache_read: Schema.optionalKey(price),
  cache_write: Schema.optionalKey(price),
});
const Catalogue = Schema.Record(
  Schema.String,
  Schema.Struct({
    models: Schema.Record(
      Schema.String,
      Schema.Struct({ cost: Schema.optionalKey(Schema.Unknown) })
    ),
  })
);
type Cost = typeof ModelCost.Type;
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
]);

const catalog = (url: string) => digest(url);
const parseCost = Schema.decodeUnknownOption(ModelCost);

const loadPrices = (url: string, timeout: number) =>
  privateHttp(
    HttpClient.get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Catalogue)),
      Effect.map((data) => {
        const entries: PriceEntry[] = [];
        for (const [provider, { models }] of Object.entries(data)) {
          for (const [model, { cost }] of Object.entries(models)) {
            const parsed = parseCost(cost);
            if (parsed._tag === "Some") {
              entries.push([provider, model.toLowerCase(), parsed.value]);
            }
          }
        }
        return entries;
      }),
      Effect.timeoutOption(`${timeout} seconds`),
      Effect.catch(() => Effect.succeed({ _tag: "None" } as const))
    )
  );

export const refreshPrices = (
  db: DatabaseSync,
  url: string,
  timeout: number,
  now: number
) =>
  Effect.gen(function* refresh() {
    const key = catalog(url);
    if (!(yield* localHistory(() => claimPriceRefresh(db, key, now)))) {
      return;
    }
    const prices = yield* loadPrices(url, timeout);
    if (prices._tag === "Some") {
      yield* localHistory(() => {
        savePrices(db, key, JSON.stringify(prices.value));
      });
    }
  });

export const readPrices = (db: DatabaseSync, url: string) => {
  const row = db
    .prepare("SELECT data FROM prices WHERE catalog = ?")
    .get(catalog(url));
  const entries = Option.match(decodeCachedText(row?.data), {
    onNone: () => [],
    onSome: decodePrices,
  });
  const models = new Map<string, Map<string, Cost>>();
  for (const [provider, model, cost] of entries) {
    const vendors = models.get(model) ?? new Map<string, Cost>();
    vendors.set(provider, cost);
    models.set(model, vendors);
  }
  return (lab: string, id: string): Cost | undefined => {
    const model = id.toLowerCase();
    const vendors = models.get(model);
    const provider = labProviders.get(lab) ?? lab;
    const first = vendors?.values().next().value;
    return vendors?.get(provider) ?? (vendors?.size === 1 ? first : undefined);
  };
};
export type Prices = ReturnType<typeof readPrices>;
