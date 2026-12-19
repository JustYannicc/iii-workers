import { createHash } from "node:crypto";

import { Schema } from "effect";

import { Turn } from "./contracts.ts";

const Rate = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 1_000_000 })
);
const base = {
  input: Rate,
  output: Rate,
  cache_read: Schema.optionalKey(Rate),
  cache_write: Schema.optionalKey(Rate),
  reasoning: Schema.optionalKey(Rate),
};
const BasePrices = Schema.Struct(base);
type Prices = typeof BasePrices.Type;
const Tier = Schema.Struct({
  ...base,
  tier: Schema.Struct({
    type: Schema.Literal("context"),
    size: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
});
const ModelCost = Schema.Struct({
  ...base,
  input_audio: Schema.optionalKey(Rate),
  output_audio: Schema.optionalKey(Rate),
  tiers: Schema.optionalKey(Schema.Array(Tier)),
  context_over_200k: Schema.optionalKey(BasePrices),
});
export type Cost = typeof ModelCost.Type;

const Catalog = Schema.Record(
  Schema.String,
  Schema.Struct({
    id: Schema.NonEmptyString,
    models: Schema.Record(
      Schema.String,
      Schema.Struct({
        id: Schema.NonEmptyString,
        cost: Schema.optionalKey(Schema.Unknown),
      })
    ),
  })
);

const parseCost = Schema.decodeUnknownSync(ModelCost, {
  onExcessProperty: "error",
});
const parseFeed = Schema.decodeUnknownSync(Schema.fromJsonString(Catalog));
const validProvider = Schema.is(Turn.fields.provider);
const validModel = Schema.is(Turn.fields.model);

const parseSources = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        provider: Turn.fields.provider,
        catalog: Turn.fields.provider,
      })
    ).check(Schema.isMaxLength(64))
  ),
  { onExcessProperty: "error" }
);

/** models.dev quotes USD per million tokens. Reject an incompatible version as a unit. */
export const snapshot = (body: string, sources = "[]") => {
  const feed = parseFeed(body);
  const mappings = parseSources(sources);
  const aliases = new Set<string>();
  for (const { provider } of mappings) {
    if (aliases.has(provider) || Object.hasOwn(feed, provider)) {
      throw new Error("Ambiguous price source");
    }
    aliases.add(provider);
  }
  const rates: Record<string, Cost & { catalog?: string }> = {};
  for (const [provider, entry] of Object.entries(feed)) {
    if (entry.id !== provider) {
      throw new Error("Inconsistent price provider");
    }
    const supported = validProvider(provider);
    const mapped = mappings.filter((mapping) => mapping.catalog === provider);
    for (const [model, description] of Object.entries(entry.models)) {
      if (description.id !== model) {
        throw new Error("Inconsistent price model");
      }
      if (description.cost === undefined) {
        continue;
      }
      const cost = parseCost(description.cost);
      let previous = 0;
      for (const { tier } of cost.tiers ?? []) {
        if (tier.size <= previous) {
          throw new Error("Unordered price tiers");
        }
        previous = tier.size;
      }
      // Validate the whole feed, then index only prices a turn can use.
      if (!(supported && validModel(model))) {
        continue;
      }
      rates[JSON.stringify([provider, model])] = cost;
      for (const mapping of mapped) {
        rates[JSON.stringify([mapping.provider, model])] = {
          ...cost,
          catalog: provider,
        };
      }
    }
  }
  if (Object.keys(rates).length === 0) {
    throw new Error("Empty price catalog");
  }
  return { hash: createHash("sha256").update(body).digest("hex"), rates };
};

const tierFor = (cost: Cost, input: number): Prices => {
  // The legacy field also occurs on models with a different explicit boundary.
  if (cost.tiers && cost.tiers.length > 0) {
    return cost.tiers.findLast(({ tier }) => input > tier.size) ?? cost;
  }
  return input > 200_000 ? (cost.context_over_200k ?? cost) : cost;
};

export const comparePrices = (turn: Turn, cost: Cost | null) => {
  const { input, output, cacheRead, cacheWrite } = turn;
  if (
    cost === null ||
    input === null ||
    output === null ||
    cacheRead === null ||
    cacheWrite === null
  ) {
    return null;
  }
  const prices = tierFor(cost, input);
  if (
    (cacheRead > 0 && prices.cache_read === undefined) ||
    (cacheWrite > 0 && prices.cache_write === undefined) ||
    (prices.reasoning !== undefined &&
      prices.reasoning !== prices.output &&
      output > 0)
  ) {
    return null;
  }
  const ordinary = input - cacheRead - cacheWrite;
  if (ordinary < 0) {
    return null;
  }
  const read = prices.cache_read ?? 0;
  const write = prices.cache_write ?? 0;
  const generated = output * prices.output;
  return {
    estimatedUsd:
      (ordinary * prices.input +
        generated +
        cacheRead * read +
        cacheWrite * write) /
      1_000_000,
    allFreshUsd: (input * prices.input + generated) / 1_000_000,
    // Cancel the common output cost before rounding. A write premium can exceed read savings.
    cacheSavingsUsd:
      (cacheRead * (prices.input - read) +
        cacheWrite * (prices.input - write)) /
      1_000_000,
  };
};

export const estimate = (turn: Turn, cost: Cost | null) =>
  comparePrices(turn, cost)?.estimatedUsd ?? null;
