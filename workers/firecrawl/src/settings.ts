// What a person may tune while the worker runs: how much a crawl or a map may take when the
// caller does not say, and the most a crawl or a reading search may ever take. Every page read
// costs credits.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const pages = (description: string, value: number) =>
  Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 1 }))
    .annotate({ description })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How much firecrawl's crawls, searches and maps take: pages per crawl when none is asked for, the most any crawl or reading search may ask for, and links per map.",
  schema: Schema.Struct({
    crawl_pages: pages(
      "Pages a crawl takes when the caller gives no limit. Each costs credits.",
      50
    ),
    crawl_pages_most: pages(
      "The most pages any one crawl may ask for; a crawl asking more is refused before Firecrawl is called.",
      1000
    ),
    search_read_most: pages(
      "The most results a search with read may fetch, counting web and news; more is refused before Firecrawl is called.",
      20
    ),
    map_links_most: pages(
      "The most links any one map may ask for; more is refused before Firecrawl is called.",
      5000
    ),
    crawl_read_pages: pages(
      "Pages firecrawl::crawls::get returns per call; the rest come with next_skip.",
      20
    ),
    map_links: pages(
      "Links a map returns when the caller gives no limit.",
      500
    ),
  }),
  // A crawl in the worker's first seconds must not run on defaults a person lowered.
  wait: "10 seconds",
});
