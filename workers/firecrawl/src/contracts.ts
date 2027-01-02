/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Firecrawl key; without it the default one is used. Reading
// one page as text is the reader's (reader::read), not this worker's.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly, asked } from "person-approval/line";

import { crawlLine } from "./lines.ts";
import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Firecrawl function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

/**
 * A call would take more than a setting allows: a crawl above `crawl_pages_most`, a search with
 * `read` above `search_read_most`, a map above `map_links_most`. Nothing was sent or spent.
 */
export const CappedBy = Schema.Literals([
  "crawl_pages_most",
  "map_links_most",
  "search_read_most",
]);
export type CappedBy = typeof CappedBy.Type;

export class TooManyPages extends Schema.TaggedError<TooManyPages>()(
  "TooManyPages",
  { asked: Schema.Int, most: Schema.Int, setting: CappedBy }
) {
  override get message() {
    return `This call may take at most ${this.most} (the ${this.setting} setting); it asked for ${this.asked}.`;
  }
}

/** A service failure, or too many pages for the settings. */
const Costly = Schema.Union([...Failure.members, TooManyPages]);

const Link = Schema.String.check(
  Schema.isPattern(/^https?:\/\/\S+$/u),
  Schema.isMaxLength(2048)
).annotate({ description: "An http or https address." });

const Hostname = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9.-]+$/u)
).annotate({ description: "A hostname, such as example.com." });

const Count = (description: string, most: number) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
      description,
    })
  );

const Text = Schema.NullOr(Schema.String);

// --- Search ---------------------------------------------------------------------------------

export const WebResult = Schema.Struct({
  description: Text,
  markdown: Schema.NullOr(Schema.String).annotate({
    description: "The page as Markdown, when `read` was true.",
  }),
  title: Text,
  url: Schema.String,
});
export type WebResult = typeof WebResult.Type;

export const NewsResult = Schema.Struct({
  date: Text,
  markdown: Text,
  snippet: Text,
  title: Text,
  url: Schema.String,
});
export type NewsResult = typeof NewsResult.Type;

export const Since = Schema.Literals(["hour", "day", "week", "month", "year"]);

export const search = defineFunction({
  title: "Search the web",
  description:
    "Searches the web through Firecrawl and returns the results, with each page's text as Markdown when `read` is true. A full result set may have more matches, indicated separately by more.web and more.news. For a link already known, read it with web::fetch (format markdown, offset 0), or reader::read as the reader's skill says.",
  error: Costly,
  id: "firecrawl::search",
  input: Schema.Struct({
    account,
    country: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/u)).annotate({
        description:
          "Where to search from, as an ISO country code. US unless given.",
      })
    ),
    exclude_domains: Schema.optionalKey(Schema.Array(Hostname)),
    include_domains: Schema.optionalKey(
      Schema.Array(Hostname).annotate({
        description:
          "Only results from these sites. Not together with exclude_domains.",
      })
    ),
    limit: Count("Most results per kind, 10 unless given.", 100),
    news: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Also search news. False unless given.",
      })
    ),
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    read: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Also fetch each result and return its main content as Markdown. Costs a credit per result; refused when the results would pass the search_read_most setting.",
      })
    ),
    since: Schema.optionalKey(
      Since.annotate({
        description:
          "Only results from the last hour, day, week, month or year.",
      })
    ),
  }),
  output: Schema.Struct({
    credits_used: Schema.NullOr(Schema.Int),
    more: Schema.Struct({ news: Schema.Boolean, web: Schema.Boolean }),
    news: Schema.Array(NewsResult),
    web: Schema.Array(WebResult),
  }),
  readOnly: true,
});

// --- Extract --------------------------------------------------------------------------------

const JsonSchema = Schema.Record(Schema.String, Schema.Json).annotate({
  description:
    'A JSON Schema the answer must follow, such as {"type":"object","properties":{…}}.',
});

export const extract = defineFunction({
  title: "Pull facts out of a page",
  description:
    "Reads one page and has Firecrawl's model pull structured data out of it, following a prompt, a JSON Schema, or both.",
  error: Failure,
  id: "firecrawl::extract-json",
  input: Schema.Struct({
    account,
    prompt: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1)).annotate({
        description: "What to pull out, in words.",
      })
    ),
    schema: Schema.optionalKey(JsonSchema),
    url: Link,
  }).check(
    Schema.makeFilter((input) =>
      input.prompt !== undefined || input.schema !== undefined
        ? undefined
        : "Give a prompt, a schema, or both."
    )
  ),
  output: Schema.Struct({
    data: Schema.Json.annotate({ description: "What the model pulled out." }),
    title: Text,
    url: Schema.String.annotate({
      description: "The page's address after redirects.",
    }),
    warning: Text,
  }),
  readOnly: true,
});

// --- Map ------------------------------------------------------------------------------------

export const SiteLink = Schema.Struct({
  description: Text,
  title: Text,
  url: Schema.String,
});
export type SiteLink = typeof SiteLink.Type;

export const Sitemap = Schema.Literals(["include", "skip", "only"]);

export const map = defineFunction({
  title: "List a site's pages",
  description:
    "Lists the addresses of a site, from its sitemap and its links, without reading the pages. When more is true, the site may have further links. Fast and cheap; use it to choose what to read or crawl.",
  error: Costly,
  id: "firecrawl::map",
  input: Schema.Struct({
    account,
    limit: Count(
      "Most links to return; the map_links setting unless given, never above map_links_most.",
      100_000
    ),
    search: Schema.optionalKey(
      Schema.String.annotate({
        description: "Order the links by how well they match these words.",
      })
    ),
    sitemap: Schema.optionalKey(
      Sitemap.annotate({
        description:
          "Use the sitemap with the links found (include), ignore it (skip), or only it (only).",
      })
    ),
    subdomains: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include subdomains. True unless given.",
      })
    ),
    url: Link,
  }),
  output: Schema.Struct({
    links: Schema.Array(SiteLink),
    more: Schema.Boolean,
  }),
  readOnly: true,
});

// --- Crawl ----------------------------------------------------------------------------------

const Patterns = (description: string) =>
  Schema.optionalKey(Schema.Array(Schema.String).annotate({ description }));

/** The input of startCrawl, and the line the person reads. */
export const crawling = asked(
  Schema.Struct({
    account,
    depth: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 0 })).annotate(
        {
          description:
            "How many links away from the start a page may be; 0 is the start page and the sitemap's pages.",
        }
      )
    ),
    entire_domain: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Follow links to any page of the site, not only below the start address.",
      })
    ),
    exclude_paths: Patterns(
      "Skip paths matching these regular expressions, such as blog/.*"
    ),
    include_paths: Patterns("Only paths matching these regular expressions."),
    limit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    ).annotate({
      description:
        "The most pages, each of which costs a credit, and a PDF one more for each of its pages; at most the crawl_pages_most setting.",
    }),
    pdf_pages: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_000, minimum: 1 })
      ).annotate({
        description:
          "The most pages read of each PDF, from its first; all of them unless given. Firecrawl charges a credit for each page of a PDF.",
      })
    ),
    sitemap: Schema.optionalKey(Sitemap),
    subdomains: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Follow links to subdomains." })
    ),
    url: Link,
  }),
  crawlLine
);

export const startCrawl = defineFunction({
  title: "Read a whole site",
  approvalDescribe: describeId({ id: "firecrawl::crawl" }),
  description:
    "Starts reading a whole site, or a part of it, as Markdown, page by page, at Firecrawl, and returns at once with its crawl_id; read the pages with firecrawl::crawl::items. Every page costs a credit, and a PDF one more for each of its pages, so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), with the most pages it may take. For a small crawl run on the engine's own machine, browser::crawl.",
  error: Schema.Union([...Costly.members, NeedsPersonApproval]),
  id: "firecrawl::crawl",
  // Firecrawl charges the card for more credits when auto top-up is on.
  onBehalf: "spends",
  input: crawling.input,
  output: Schema.Struct({
    crawl_id: Schema.String,
    limit: Schema.Int.annotate({
      description: "The most pages this crawl will take.",
    }),
  }),
});

export const describeCrawl = describeContract({
  ...startCrawl,
  input: crawling.described,
});

export const CrawledPage = Schema.Struct({
  error: Text,
  markdown: Text,
  status_code: Schema.NullOr(Schema.Int),
  title: Text,
  url: Text,
});
export type CrawledPage = typeof CrawledPage.Type;

export const getCrawl = defineFunction({
  title: "Read the pages of a crawl",
  description:
    "How a crawl is doing, and the pages it has read so far in crawl order, a few at a time (the crawl_read_pages setting): call again with `after` set to `next_after` for the next ones.",
  error: Failure,
  id: "firecrawl::crawl::items",
  input: Schema.Struct({
    account,
    after: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "How many pages were already read: next_after of the last answer.",
      })
    ),
    crawl_id: Id,
  }),
  output: Schema.Struct({
    completed: Schema.NullOr(Schema.Int).annotate({
      description: "Pages read so far.",
    }),
    credits_used: Schema.NullOr(Schema.Int),
    expires_at: Text,
    items: Schema.Array(CrawledPage),
    next_after: Schema.NullOr(Schema.Int).annotate({
      description:
        "Pass as `after` for the next pages; null when there are no more yet.",
    }),
    status: Schema.String.annotate({
      description: "scraping, completed, failed or cancelled.",
    }),
    total: Schema.NullOr(Schema.Int).annotate({
      description: "Pages the crawl has tried so far.",
    }),
  }),
  readOnly: true,
});

export const cancelCrawl = defineFunction({
  title: "Stop a crawl",
  description:
    "Stops a crawl. Pages already read stay readable until the crawl expires.",
  error: Failure,
  id: "firecrawl::crawl::cancel",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ account, crawl_id: Id })),
  output: Schema.Struct({ crawl_id: Schema.String, status: Schema.String }),
});

// --- Credits --------------------------------------------------------------------------------

export const getCredits = defineFunction({
  title: "Show the credits left",
  description:
    "The credits the Firecrawl account has left in this billing period.",
  error: Failure,
  id: "firecrawl::credits",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    period_end: Text,
    period_start: Text,
    plan: Schema.NullOr(Schema.Finite).annotate({
      description: "Credits the plan gives per period.",
    }),
    remaining: Schema.Finite,
  }),
  readOnly: true,
});
