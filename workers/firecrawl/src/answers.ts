// What Firecrawl answers, as far as this worker reads it. Firecrawl leaves out or nulls most
// fields freely, so each is optional here and becomes null in the functions' output.
import { Schema } from "effect";

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

/** A field Firecrawl may leave out or null, as null. */
export const orNull = <A>(value: A | null | undefined): A | null =>
  value ?? null;

const Metadata = Schema.Struct({
  error: maybe(Schema.String),
  sourceURL: maybe(Schema.String),
  statusCode: maybe(Schema.Int),
  // A page may give several titles; the first is kept.
  title: maybe(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  url: maybe(Schema.String),
});
type PageMetadata = typeof Metadata.Type;

/** The page's address after redirects, else the one asked for. */
export const urlOf = (metadata: PageMetadata | null | undefined) =>
  metadata?.url ?? metadata?.sourceURL ?? null;

export const titleOf = (metadata: PageMetadata | null | undefined) => {
  const title = metadata?.title;
  if (title === null || title === undefined || typeof title === "string") {
    return title ?? null;
  }
  return title[0] ?? null;
};

export const SearchAnswer = Schema.Struct({
  creditsUsed: maybe(Schema.Int),
  data: Schema.Struct({
    news: maybe(
      Schema.Array(
        Schema.Struct({
          date: maybe(Schema.String),
          markdown: maybe(Schema.String),
          snippet: maybe(Schema.String),
          title: maybe(Schema.String),
          url: Schema.String,
        })
      )
    ),
    web: maybe(
      Schema.Array(
        Schema.Struct({
          description: maybe(Schema.String),
          markdown: maybe(Schema.String),
          title: maybe(Schema.String),
          url: Schema.String,
        })
      )
    ),
  }),
});

export const ScrapeAnswer = Schema.Struct({
  data: Schema.Struct({
    json: Schema.Json,
    metadata: maybe(Metadata),
    warning: maybe(Schema.String),
  }),
});

export const MapAnswer = Schema.Struct({
  links: Schema.Array(
    Schema.Struct({
      description: maybe(Schema.String),
      title: maybe(Schema.String),
      url: Schema.String,
    })
  ),
});

export const CrawlStarted = Schema.Struct({ id: Schema.String });

export const CrawlAnswer = Schema.Struct({
  completed: maybe(Schema.Int),
  creditsUsed: maybe(Schema.Int),
  data: maybe(
    Schema.Array(
      Schema.Struct({
        markdown: maybe(Schema.String),
        metadata: maybe(Metadata),
      })
    )
  ),
  expiresAt: maybe(Schema.String),
  next: maybe(Schema.String),
  status: Schema.String,
  total: maybe(Schema.Int),
});

export const CancelAnswer = Schema.Struct({ status: Schema.String });

export const CreditsAnswer = Schema.Struct({
  data: Schema.Struct({
    billingPeriodEnd: maybe(Schema.String),
    billingPeriodStart: maybe(Schema.String),
    planCredits: maybe(Schema.Finite),
    remainingCredits: Schema.Finite,
  }),
});

/**
 * Where the next part of a crawl starts: Firecrawl gives the whole address of the next part, and
 * only its `skip` is passed on, so a caller never sends the worker an address to fetch.
 */
export const skipOf = (next: string | null | undefined): number | null => {
  if (next === null || next === undefined) {
    return null;
  }
  const skip = URL.canParse(next)
    ? new URL(next).searchParams.get("skip")
    : null;
  const value = skip === null ? Number.NaN : Number(skip);
  return Number.isInteger(value) && value >= 0 ? value : null;
};
