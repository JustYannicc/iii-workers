// Audible's answers as they come, and how they become this worker's shapes. Audible leaves most
// fields out or null depending on the response groups asked for and the title, so every field is
// optional here and the shapes say what is known. The field names are those the community
// clients read (mkb79/Audible's API notes, Libation's generated DTOs).
import { Schema } from "effect";

import type { Book, Money, Price } from "./contracts/shapes.ts";

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const RawMoney = Schema.Struct({
  base: maybe(Schema.Finite),
  currency_code: maybe(Schema.String),
  type: maybe(Schema.String),
});

const RawPrice = Schema.Struct({
  credit_price: maybe(Schema.Finite),
  is_credit_price_eligible: maybe(Schema.Boolean),
  list_price: maybe(RawMoney),
  lowest_price: maybe(RawMoney),
});

// oxlint-disable-next-line no-redeclare -- a schema and its type share a name, as Effect schemas do.
export const RawProduct = Schema.Struct({
  asin: Schema.String,
  authors: maybe(
    Schema.Array(
      Schema.Struct({ asin: maybe(Schema.String), name: Schema.String })
    )
  ),
  is_ayce: maybe(Schema.Boolean),
  is_buyable: maybe(Schema.Boolean),
  is_finished: maybe(Schema.Boolean),
  is_returnable: maybe(Schema.Boolean),
  language: maybe(Schema.String),
  listening_status: maybe(
    Schema.Struct({
      is_finished: maybe(Schema.Boolean),
      percent_complete: maybe(Schema.Finite),
      time_remaining_seconds: maybe(Schema.Finite),
    })
  ),
  merchandising_summary: maybe(Schema.String),
  narrators: maybe(Schema.Array(Schema.Struct({ name: Schema.String }))),
  origin_type: maybe(Schema.String),
  percent_complete: maybe(Schema.Finite),
  plans: maybe(
    Schema.Array(Schema.Struct({ plan_name: maybe(Schema.String) }))
  ),
  price: maybe(RawPrice),
  product_images: maybe(Schema.Record(Schema.String, Schema.String)),
  publisher_name: maybe(Schema.String),
  publisher_summary: maybe(Schema.String),
  purchase_date: maybe(Schema.String),
  rating: maybe(
    Schema.Struct({
      overall_distribution: maybe(
        Schema.Struct({
          average_rating: maybe(Schema.Finite),
          num_ratings: maybe(Schema.Finite),
        })
      ),
    })
  ),
  release_date: maybe(Schema.String),
  runtime_length_min: maybe(Schema.Finite),
  series: maybe(
    Schema.Array(
      Schema.Struct({
        asin: maybe(Schema.String),
        sequence: maybe(Schema.String),
        title: Schema.String,
      })
    )
  ),
  subtitle: maybe(Schema.String),
  title: Schema.String,
});
export type RawProduct = typeof RawProduct.Type;

/** The groups that give a book's description, its price and its people. */
export const PRODUCT_GROUPS =
  "contributors,media,price,product_attrs,product_desc,product_extended_attrs,product_plans,rating,series";

/** Audible's summaries are HTML; the shapes promise plain text. */
export const plain = (html: string) =>
  html
    .replaceAll(/<br\s*\/?>|<\/p>/giu, "\n")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();

const set = <K extends string, V>(
  key: K,
  value: V | null | undefined
): Partial<Record<K, V>> => {
  const field: Partial<Record<K, V>> = {};
  if (value !== undefined && value !== null) {
    field[key] = value;
  }
  return field;
};

export const toBook = (raw: RawProduct): Book => {
  const summary = raw.publisher_summary ?? raw.merchandising_summary;
  const rating = raw.rating?.overall_distribution;
  return {
    asin: raw.asin,
    authors: (raw.authors ?? []).map((author) => author.name),
    narrators: (raw.narrators ?? []).map((narrator) => narrator.name),
    series: (raw.series ?? []).map((series) => ({
      title: series.title,
      ...set("asin", series.asin),
      ...set("position", series.sequence),
    })),
    title: raw.title,
    ...set(
      "cover_url",
      raw.product_images?.["500"] ?? Object.values(raw.product_images ?? {})[0]
    ),
    ...set("language", raw.language),
    ...set("publisher", raw.publisher_name),
    ...(typeof rating?.average_rating === "number" &&
    typeof rating.num_ratings === "number"
      ? {
          rating: {
            average: rating.average_rating,
            count: Math.round(rating.num_ratings),
          },
        }
      : {}),
    ...set("release_date", raw.release_date),
    ...set(
      "runtime_minutes",
      typeof raw.runtime_length_min === "number"
        ? Math.round(raw.runtime_length_min)
        : undefined
    ),
    ...set("subtitle", raw.subtitle),
    ...set(
      "summary",
      typeof summary === "string" && summary !== "" ? plain(summary) : undefined
    ),
  };
};

const money = (raw: typeof RawMoney.Type | null | undefined): Money | null =>
  typeof raw?.base === "number" &&
  typeof raw.currency_code === "string" &&
  raw.currency_code !== ""
    ? { amount: raw.base, currency: raw.currency_code }
    : null;

export const toPrice = (raw: RawProduct): Price | null => {
  if (!raw.price) {
    return null;
  }
  const list = money(raw.price.list_price);
  const lowest = money(raw.price.lowest_price) ?? list;
  return {
    credits:
      raw.price.is_credit_price_eligible === false
        ? null
        : (raw.price.credit_price ??
          (raw.price.is_credit_price_eligible ? 1 : null)),
    list,
    lowest,
    on_sale:
      list !== null &&
      lowest !== null &&
      lowest.currency === list.currency &&
      lowest.amount < list.amount,
  };
};

/** Whether the Plus catalogue covers it: Audible names that plan Minerva or AYCE inside. */
export const inPlus = (raw: RawProduct) =>
  raw.is_ayce === true ||
  (raw.plans ?? []).some((plan) =>
    /minerva|ayce|plus/iu.test(plan.plan_name ?? "")
  );

export const toProduct = (raw: RawProduct) => ({
  ...toBook(raw),
  in_plus_catalog: inPlus(raw),
  price: toPrice(raw),
});

/** How the person holds a title: through Plus, as a free one, or bought. */
const kindOf = (raw: RawProduct, origin: string) => {
  if (raw.is_ayce === true) {
    return "plus" as const;
  }
  return /free/iu.test(origin) ? ("free" as const) : ("owned" as const);
};

export const toLibraryItem = (raw: RawProduct) => {
  const status = raw.listening_status;
  const percent = status?.percent_complete ?? raw.percent_complete;
  const origin = raw.origin_type ?? "";
  return {
    ...toBook(raw),
    finished: status?.is_finished ?? raw.is_finished ?? false,
    kind: kindOf(raw, origin),
    ...set("percent_complete", percent),
    ...set("purchased_at", raw.purchase_date),
    ...set("returnable", raw.is_returnable),
    ...set(
      "seconds_left",
      typeof status?.time_remaining_seconds === "number"
        ? Math.round(status.time_remaining_seconds)
        : undefined
    ),
  };
};
