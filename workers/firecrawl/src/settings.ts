// What a person may tune while the worker runs: how much a crawl or a map may take when the
// caller does not say, and the most a crawl or a reading search may ever take. Every page read
// costs credits.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const pages = (title: string, description: string, value: number) =>
  Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 1 }))
    .annotate({ title, description })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How much firecrawl's crawls, searches and maps take: pages per crawl when none is asked for, the most any crawl or reading search may ask for, and links per map.",
  schema: Schema.Struct({
    crawl_pages: pages(
      "Pages per crawl",
      "How many pages a crawl reads at most when a call does not say, with every page read costing Firecrawl credits.",
      50
    ),
    crawl_pages_most: pages(
      "Largest crawl (pages)",
      "Refuse crawls that ask for more pages than this, since every page costs Firecrawl credits.",
      1000
    ),
    search_read_most: pages(
      "Largest search with page text (results)",
      "Refuse searches that would read the pages of more results than this, web and news together, since every page read costs Firecrawl credits.",
      20
    ),
    map_links_most: pages(
      "Largest site map (links)",
      "Refuse site maps that ask for more links than this.",
      5000
    ),
    crawl_read_pages: pages(
      "Crawled pages per answer",
      "How many crawled pages one answer holds, leaving the rest for the next call.",
      20
    ),
    map_links: pages(
      "Links per site map",
      "How many links a site map returns at most when a call does not say.",
      500
    ),
  }),
  // A crawl in the worker's first seconds must not run on defaults a person lowered.
  wait: "10 seconds",
});
